import type { ProviderEntity } from '@ismou-workspace/contracts';
import type { DriveItem } from '@ismou-workspace/drive-contracts';

/* A WebDAV resource as a `drive.item`. */

/** What the bridge asks of every file and folder. Nextcloud's own are ignored elsewhere. */
export const FILE_PROPS = [
  'd:resourcetype',
  'd:getcontentlength',
  'd:getcontenttype',
  'd:getlastmodified',
  'd:getetag',
  'oc:fileid',
  'oc:size',
  'nc:has-preview',
  'nc:contained-folder-count',
  'nc:contained-file-count',
  'nc:metadata-photos-size',
];

export interface DavFile {
  /** Canonical and absolute; a folder's ends with `/`. */
  href: string;
  name: string;
  folder: boolean;
  size: number | null;
  contentType: string | null;
  modified: Date | null;
  etag: string | null;
  fileId: string | null;
  hasPreview: boolean;
  /** A folder's direct children, when the server counts them. */
  counts: { folders: number; files: number } | null;
  pixels: { width: number; height: number } | null;
}

export interface Trashed {
  trashedAt: Date;
  /** When the trash deletes it for good. */
  deletesAt: Date;
}

export const TRASH_DAYS = 30;

export const trashedSince = (trashedAt: Date): Trashed => ({
  trashedAt,
  deletesAt: new Date(trashedAt.getTime() + TRASH_DAYS * 86_400_000),
});

/** An address written one way, however the server escaped it. */
export function canonicalHref(href: string): string {
  const url = new URL(href);
  url.pathname = url.pathname
    .split('/')
    .map((segment) => {
      try {
        return encodeURIComponent(decodeURIComponent(segment));
      } catch {
        return segment;
      }
    })
    .join('/');
  return url.href;
}

export const nameOfHref = (href: string): string => {
  const segment = new URL(href).pathname.split('/').filter(Boolean).at(-1) ?? '';
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** The folder holding an address. */
export const parentHref = (href: string) => new URL(href.endsWith('/') ? '..' : '.', href).href;

export const childHref = (folder: string, name: string, isFolder: boolean) =>
  `${folder}${encodeURIComponent(name)}${isFolder ? '/' : ''}`;

export interface FileView {
  ownerId: string;
  placeId: string;
  id: string;
  parentId: string | null;
  url: string | null;
  writable: boolean;
  trashed?: Trashed | undefined;
  /** In the trash, by itself or below a folder that is. */
  inTrash?: boolean;
}

export function fileEntityOf(file: DavFile, view: FileView): ProviderEntity {
  const data: DriveItem = {
    kind: file.folder ? 'folder' : 'file',
    name: file.name,
    contentType: file.folder ? null : (file.contentType ?? 'application/octet-stream'),
    size: file.size,
    width: file.pixels?.width ?? null,
    height: file.pixels?.height ?? null,
    durationMs: null,
    hasThumbnail: !file.folder && file.hasPreview,
    contents: file.counts
      ? {
          folders: file.counts.folders,
          photos: 0,
          videos: 0,
          audio: 0,
          documents: 0,
          other: file.counts.files,
        }
      : null,
    covers: [],
    version: null,
    contentChangedAt: null,
    trashedAt: view.trashed?.trashedAt.toISOString() ?? null,
    inTrash: view.inTrash ?? view.trashed !== undefined,
    deletesAt: view.trashed?.deletesAt.toISOString() ?? null,
    createdBy: { accountId: view.ownerId, appId: 'dav' },
  };
  return {
    id: view.id,
    parentId: view.parentId,
    url: view.url,
    createdAt: null,
    updatedAt: file.modified?.toISOString() ?? null,
    place: view.placeId,
    ...(!view.writable && { writable: false }),
    data,
  };
}

/** A name as folders compare them: whatever the case and the accents. */
export const comparable = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/** The name, or the first "name (2).ext" none of `taken` holds. */
export function freeNameOf(name: string, taken: readonly string[], folder = false): string {
  const used = new Set(taken.map(comparable));
  if (!used.has(comparable(name))) return name;
  const dot = folder ? -1 : name.lastIndexOf('.');
  const [stem, extension] = dot <= 0 ? [name, ''] : [name.slice(0, dot), name.slice(dot)];
  for (let number = 2; ; number += 1) {
    const candidate = `${stem} (${number})${extension}`;
    if (!used.has(comparable(candidate))) return candidate;
  }
}
