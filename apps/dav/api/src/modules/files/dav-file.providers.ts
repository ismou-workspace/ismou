import type {
  CoreChangesClient,
  ProviderCall,
  ProviderInput,
  Providers,
} from '@ismou-workspace/app-server';
import {
  DRIVE_FILE_PART,
  DRIVE_ITEM_OPERATIONS,
  DRIVE_ITEM_TYPE_ID,
  type DriveItemAncestors,
  type DriveItemCopyResult,
  DriveItemCopySchema,
  DriveItemListParamsSchema,
  DriveItemUpdateSchema,
  type DriveReplaceResult,
  FolderCreationSchema,
} from '@ismou-workspace/drive-contracts';
import { HTTPException } from 'hono/http-exception';
import { answering, type DavSources } from '../connections/dav-sources';
import {
  done,
  operationBody,
  parseInput,
  parseOrRefuse,
  requireMethod,
} from '../providing/provider-input';
import type { DavRefRepository } from '../refs/dav-ref.repository';
import type { DavFileService } from './dav-file.service';
import { createDavFileTools } from './dav-file-tools';
import type { FileGateway } from './file.gateway';

/** What browsers may render by themselves: anything else is downloaded, as bytes of no type. */
const INLINE_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'video/mp4',
  'video/webm',
  'video/ogg',
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/flac',
  'application/pdf',
];

const MULTIPART = 'multipart/form-data';

export interface DavFileProvidersOptions {
  service: DavFileService;
  /** What a tool changes beyond the entity it answers. */
  changes: Pick<CoreChangesClient, 'entity'>;
  gateway: FileGateway;
  sources: DavSources;
  refs: DavRefRepository;
}

/** RFC 6266: a plain ASCII fallback, then the exact UTF-8 name for the browsers reading it. */
function contentDisposition(disposition: 'inline' | 'attachment', name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function fileOf(form: FormData): File {
  const file = form.get(DRIVE_FILE_PART);
  if (!(file instanceof File)) {
    throw new HTTPException(400, { message: `Send the file in a "${DRIVE_FILE_PART}" part.` });
  }
  return file;
}

/** The files of the account's servers, as `drive.item`; folders are the servers'. */
export function createDavFileProviders({
  service,
  gateway,
  sources,
  refs,
  changes,
}: DavFileProvidersOptions): Providers {
  async function create(call: ProviderCall, parentId: string | null, input: ProviderInput) {
    if (input.contentType?.startsWith(MULTIPART)) {
      const { connection, file } = await service.upload(
        call,
        parentId,
        fileOf(await input.formData()),
      );
      return service.entityOf(connection, file, call.ownerId);
    }
    const { name, ifExists } = await parseInput(FolderCreationSchema, input);
    const { connection, file } = await service.createFolder(call, parentId, name, ifExists);
    return service.entityOf(connection, file, call.ownerId);
  }

  async function content(call: ProviderCall, itemId: string, request: Request) {
    requireMethod(request, 'GET');
    const { connection, file } = await service.item(call, itemId);
    if (file.folder) throw new HTTPException(400, { message: 'A folder has no content.' });
    const response = await answering(connection, () =>
      gateway.get(connection, file.href, request.headers.get('range')),
    );
    const type = file.contentType ?? '';
    const inline = INLINE_TYPES.includes(type);
    const headers = new Headers({
      'Content-Type': inline ? type : 'application/octet-stream',
      'Content-Disposition': contentDisposition(inline ? 'inline' : 'attachment', file.name),
      'Cache-Control': 'private, no-cache',
      'Accept-Ranges': 'bytes',
    });
    for (const name of ['Content-Length', 'Content-Range']) {
      const value = response.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers });
  }

  return {
    [DRIVE_ITEM_TYPE_ID]: {
      list: async (call, params) =>
        service.list(call, parseOrRefuse(DriveItemListParamsSchema, params)),
      read: (call, itemId) => service.read(call, itemId),

      async contains(_call, ancestor, itemId) {
        const [above, below] = [refs.find(ancestor.id), refs.find(itemId)];
        return (
          ancestor.type === DRIVE_ITEM_TYPE_ID &&
          above !== undefined &&
          below?.connectionId === above.connectionId &&
          below.href.startsWith(above.href)
        );
      },

      async ancestors(call, itemId) {
        const above = await service.ancestors({ ...call, within: undefined }, itemId);
        return above.reverse().map(({ id }) => ({ type: DRIVE_ITEM_TYPE_ID, id }));
      },

      create,
      tools: createDavFileTools({ service, changes }),

      async update(call, itemId, { parentId, input }) {
        const change = input ? await parseInput(DriveItemUpdateSchema, input) : {};
        const { connection, file } = await service.update(call, itemId, {
          name: change.name,
          parentId: change.root ? null : parentId,
        });
        return service.entityOf(connection, file, call.ownerId, { id: itemId });
      },

      delete: (call, itemId) => service.delete(call, itemId),

      operations: {
        [DRIVE_ITEM_OPERATIONS.content]: content,

        [DRIVE_ITEM_OPERATIONS.thumbnail]: async (call, itemId, request) => {
          requireMethod(request, 'GET');
          const { connection, file } = await service.item(call, itemId);
          if (!file.hasPreview || !file.fileId) {
            throw new HTTPException(404, { message: 'No picture of it.' });
          }
          const fileId = file.fileId;
          const picture = await answering(connection, () => gateway.preview(connection, fileId));
          return new Response(picture.body, {
            headers: {
              'Content-Type': picture.headers.get('content-type') ?? 'image/png',
              'Cache-Control': 'private, no-cache',
            },
          });
        },

        [DRIVE_ITEM_OPERATIONS.ancestors]: async (call, itemId, request) => {
          requireMethod(request, 'GET');
          return Response.json({
            ancestors: await service.ancestors(call, itemId),
          } satisfies DriveItemAncestors);
        },

        [DRIVE_ITEM_OPERATIONS.trash]: async (call, itemId, request) => {
          requireMethod(request, 'POST');
          await service.trash(call, itemId);
          return done();
        },

        [DRIVE_ITEM_OPERATIONS.restore]: async (call, itemId, request) => {
          requireMethod(request, 'POST');
          await service.restore(call, itemId);
          return done();
        },

        [DRIVE_ITEM_OPERATIONS.replaceContent]: async (call, itemId, request) => {
          requireMethod(request, 'PUT');
          if (!request.headers.get('content-type')?.startsWith(MULTIPART)) {
            throw new HTTPException(415, { message: 'Send the new version as multipart.' });
          }
          await service.replace(call, itemId, fileOf(await request.formData()));
          return Response.json({ version: null } satisfies DriveReplaceResult);
        },

        [DRIVE_ITEM_OPERATIONS.copy]: async (call, itemId, request) => {
          const { parentId } = await operationBody(DriveItemCopySchema, request);
          const id = await service.copy(call, itemId, parentId);
          return Response.json({ id } satisfies DriveItemCopyResult, { status: 201 });
        },
      },

      active: sources.active,
      writable: sources.writable,
      places: (call) => sources.places(call),
    },
  };
}
