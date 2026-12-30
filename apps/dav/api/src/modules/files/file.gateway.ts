import type { DavEntry } from '../connections/dav.client';
import type { DavConnection } from '../connections/dav-connection.repository';
import type { DavConnectionService } from '../connections/dav-connection.service';
import { DavFailure, isDavFailure } from '../connections/dav-errors';
import { childNames, numberOf, textOf } from '../connections/dav-props';
import { escapeXml, xmlDocument } from '../connections/dav-xml';
import { canonicalHref, type DavFile, FILE_PROPS, nameOfHref } from './dav-file.mapper';

/* The seven WebDAV verbs files need, and Nextcloud's search and previews. */

/** Where the bridge keeps what it moved to the trash of a server that has none. */
export const FOLDER_TRASH = '.ismou-trash';

export function fileOfEntry(entry: DavEntry): DavFile {
  const { props } = entry;
  const folder = childNames(props.resourcetype).includes('collection');
  const href = canonicalHref(folder && !entry.href.endsWith('/') ? `${entry.href}/` : entry.href);
  const modified = Date.parse(textOf(props.getlastmodified) ?? '');
  const size = numberOf(folder ? props.size : props.getcontentlength);
  const folders = numberOf(props.containedFolderCount);
  const files = numberOf(props.containedFileCount);
  const pixels = props.metadataPhotosSize as { width?: unknown; height?: unknown } | undefined;
  const width = numberOf(pixels?.width);
  const height = numberOf(pixels?.height);
  return {
    href,
    name: nameOfHref(href),
    folder,
    size: size === undefined || size < 0 ? null : Math.floor(size),
    contentType: folder ? null : (textOf(props.getcontenttype)?.split(';')[0]?.trim() ?? null),
    modified: Number.isNaN(modified) ? null : new Date(modified),
    etag: textOf(props.getetag) || null,
    fileId: textOf(props.fileid) ?? null,
    hasPreview: textOf(props.hasPreview) === 'true',
    counts: folders !== undefined && files !== undefined ? { folders, files } : null,
    pixels:
      width && height && width > 0 && height > 0
        ? { width: Math.floor(width), height: Math.floor(height) }
        : null,
  };
}

/** Nextcloud's address before `/remote.php`, and the user's id in it. */
export function nextcloudOf(connection: DavConnection): { base: string; user: string } | undefined {
  if (connection.kind !== 'nextcloud' || !connection.filesUrl) return undefined;
  const match = /^(.*)\/remote\.php\/dav\/files\/([^/]+)\/$/.exec(connection.filesUrl);
  return match ? { base: `${match[1]}`, user: match[2] ?? '' } : undefined;
}

export interface FileGatewayOptions {
  connections: DavConnectionService;
}

export function createFileGateway({ connections }: FileGatewayOptions) {
  const client = (connection: DavConnection) => connections.client(connection);
  const transfer = (connection: DavConnection) => connections.client(connection, { files: true });

  async function propfind(connection: DavConnection, url: string, depth: '0' | '1') {
    return (await client(connection).propfind(url, FILE_PROPS, depth)).map(fileOfEntry);
  }

  /** The destination of a `MOVE` or `COPY`, never over another. */
  const to = (destination: string) => ({ destination, overwrite: 'F' });

  return {
    propfind,

    async stat(connection: DavConnection, url: string): Promise<DavFile> {
      const [found] = await propfind(connection, url, '0');
      if (!found) throw new DavFailure(502, 'The server answered nothing.');
      return found;
    },

    /** What lies directly in a folder, the bridge's own trash left out. */
    async children(connection: DavConnection, url: string): Promise<DavFile[]> {
      const folder = canonicalHref(url);
      return (await propfind(connection, url, '1')).filter(
        (file) =>
          // Only what is in it, whatever the server says.
          file.href !== folder &&
          file.href.startsWith(folder) &&
          file.name !== FOLDER_TRASH &&
          file.href.slice(folder.length).replace(/\/$/, '').indexOf('/') < 0,
      );
    },

    /** A new file, or with `etag` a new version of one: never written over without it. */
    async put(
      connection: DavConnection,
      url: string,
      body: Blob,
      { etag, type }: { etag?: string; type: string },
    ) {
      await transfer(connection).ask(url, {
        method: 'PUT',
        headers: {
          'content-type': type || 'application/octet-stream',
          'content-length': String(body.size),
          ...(etag === undefined ? { 'if-none-match': '*' } : { 'if-match': etag }),
        },
        body,
      });
    },

    async makeFolder(connection: DavConnection, url: string) {
      await client(connection).ask(url, { method: 'MKCOL' });
    },

    async move(connection: DavConnection, from: string, destination: string) {
      await client(connection).ask(from, { method: 'MOVE', headers: to(destination) });
    },

    async copy(connection: DavConnection, from: string, destination: string) {
      await transfer(connection).ask(from, {
        method: 'COPY',
        headers: { ...to(destination), depth: 'infinity' },
      });
    },

    async remove(connection: DavConnection, url: string) {
      await client(connection).ask(url, { method: 'DELETE' });
    },

    /** Whether something is there. */
    async exists(connection: DavConnection, url: string): Promise<boolean> {
      try {
        await propfind(connection, url, '0');
        return true;
      } catch (error) {
        if (isDavFailure(error, 404)) return false;
        throw error;
      }
    },

    /** The bytes, or the part asked. */
    get(connection: DavConnection, url: string, range: string | null) {
      return transfer(connection).ask(url, { headers: { ...(range && { range }) } });
    },

    /** Nextcloud's picture of a file. */
    async preview(connection: DavConnection, fileId: string) {
      const nextcloud = nextcloudOf(connection);
      if (!nextcloud) throw new DavFailure(404, 'No picture of it.');
      const query = new URLSearchParams({ fileId, x: '512', y: '512', a: '1' });
      return client(connection).ask(`${nextcloud.base}/index.php/core/preview?${query}`);
    },

    /**
     * Nextcloud's search of the account's files: by name (`words`), or all of them, latest first.
     */
    async search(
      connection: DavConnection,
      { words, fileId, limit }: { words?: string; fileId?: string; limit: number },
    ): Promise<DavFile[]> {
      const nextcloud = nextcloudOf(connection);
      if (!nextcloud) return [];
      const literal = (value: string) => `<d:literal>${escapeXml(value)}</d:literal>`;
      const condition = fileId
        ? `<d:eq><d:prop><oc:fileid/></d:prop>${literal(fileId)}</d:eq>`
        : words
          ? // `%` and `_` are wildcards: what was typed is only itself.
            `<d:like><d:prop><d:displayname/></d:prop>${literal(`%${words.replace(/[\\%_]/g, '\\$&')}%`)}</d:like>`
          : '<d:not><d:is-collection/></d:not>';
      const props = FILE_PROPS.map((name) => `<${name}/>`).join('');
      const body = xmlDocument(
        'd:searchrequest',
        `<d:basicsearch><d:select><d:prop>${props}</d:prop></d:select><d:from><d:scope><d:href>/files/${escapeXml(decodeURIComponent(nextcloud.user))}</d:href><d:depth>infinity</d:depth></d:scope></d:from><d:where>${condition}</d:where><d:orderby><d:order><d:prop><d:getlastmodified/></d:prop><d:descending/></d:order></d:orderby><d:limit><d:nresults>${limit}</d:nresults></d:limit></d:basicsearch>`,
      );
      const { entries } = await client(connection).multistatus(
        `${nextcloud.base}/remote.php/dav/`,
        'SEARCH',
        body,
        { 'content-type': 'text/xml' },
      );
      const home = canonicalHref(connection.filesUrl as string);
      return entries
        .map(fileOfEntry)
        .filter(
          (file) =>
            file.href !== home &&
            file.href.startsWith(home) &&
            !file.href.startsWith(`${home}${FOLDER_TRASH}/`),
        );
    },

    /** The bytes the account's files take, when the server says. */
    async used(connection: DavConnection, url: string): Promise<number | undefined> {
      const [entry] = await client(connection).propfind(url, ['d:quota-used-bytes'], '0');
      return numberOf(entry?.props.quotaUsedBytes);
    },
  };
}

export type FileGateway = ReturnType<typeof createFileGateway>;
