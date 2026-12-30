import type { DavClient, DavEntry } from '../connections/dav.client';
import { isDavFailure } from '../connections/dav-errors';
import { childNames, textOf } from '../connections/dav-props';
import { escapeXml, propfindBody, xmlDocument } from '../connections/dav-xml';

/*
 * The objects of address books and calendars, parsed, in memory only: what a server holds is
 * never stored, and a restart reads it again. A collection is asked for its token first, and for
 * nothing else while it is the same.
 */

export type CollectionKind = 'calendar' | 'address-book';

/** One object of a collection. */
export interface CachedObject<Value> {
  etag: string;
  value: Value;
}

export interface CollectionContent<Value> {
  objects: ReadonlyMap<string, CachedObject<Value>>;
  /** The hrefs that changed or went since the last reading; all of them at the first. */
  changed: readonly string[];
}

export interface CollectionRequest<Value> {
  /** Stable for the collection: its connection and address. */
  key: string;
  client: DavClient;
  url: string;
  kind: CollectionKind;
  /** `undefined`: the object isn't one the bridge shows (or can't be read). */
  parse: (data: string, href: string) => Value | undefined;
}

interface Entry {
  token: string | undefined;
  syncToken: string | undefined;
  objects: Map<string, CachedObject<unknown>>;
  /** Objects left out stay known, so that they aren't asked again. */
  etags: Map<string, string>;
  sizes: Map<string, number>;
  bytes: number;
}

const MAX_BYTES = 64 * 1024 * 1024;
const MULTIGET_CHUNK = 200;
/** A token the server no longer takes. */
const STALE_TOKEN = [403, 409, 410];

const DATA = {
  calendar: { report: 'c:calendar-multiget', prop: 'c:calendar-data', name: 'calendarData' },
  'address-book': {
    report: 'cr:addressbook-multiget',
    prop: 'cr:address-data',
    name: 'addressData',
  },
} as const;

const etagOf = (entry: DavEntry) => textOf(entry.props.getetag) ?? '';

export function createCollectionCache({ maxBytes = MAX_BYTES }: { maxBytes?: number } = {}) {
  /** In order of use: the first goes first. */
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<CollectionContent<unknown>>>();

  function keep(key: string, entry: Entry) {
    entries.delete(key);
    entries.set(key, entry);
    let total = 0;
    for (const { bytes } of entries.values()) total += bytes;
    for (const [other, { bytes }] of entries) {
      if (total <= maxBytes || other === key) break;
      entries.delete(other);
      total -= bytes;
    }
  }

  /** What tells the collection changed, and whether it syncs. */
  async function probe({ client, url }: CollectionRequest<unknown>) {
    const [found] = await client.propfind(
      url,
      ['d:sync-token', 'cs:getctag', 'd:supported-report-set'],
      '0',
    );
    const props = found?.props ?? {};
    const reports = (props.supportedReportSet as { supportedReport?: unknown })?.supportedReport;
    const syncs = [reports]
      .flat()
      .some((report) =>
        childNames((report as { report?: unknown } | undefined)?.report).includes('syncCollection'),
      );
    return { token: textOf(props.syncToken) ?? textOf(props.getctag), syncs };
  }

  async function multiget<Value>(
    { client, url, kind, parse }: CollectionRequest<Value>,
    hrefs: readonly string[],
  ) {
    const { report, prop, name } = DATA[kind];
    const found: { href: string; etag: string; data: string; value: Value | undefined }[] = [];
    for (let start = 0; start < hrefs.length; start += MULTIGET_CHUNK) {
      const wanted = hrefs
        .slice(start, start + MULTIGET_CHUNK)
        .map((href) => `<d:href>${escapeXml(new URL(href).pathname)}</d:href>`)
        .join('');
      const body = xmlDocument(report, `<d:prop><d:getetag/><${prop}/></d:prop>${wanted}`);
      const answered = await client.multistatus(url, 'REPORT', body, { depth: '1' });
      for (const entry of answered.entries) {
        const data = textOf(entry.props[name]);
        if (data === undefined) continue;
        found.push({
          href: entry.href,
          etag: etagOf(entry),
          data,
          value: parse(data, entry.href),
        });
      }
    }
    return found;
  }

  /** The changes since `syncToken`; `undefined` when the server no longer takes it. */
  async function synced({ client, url }: CollectionRequest<unknown>, syncToken: string) {
    const body = xmlDocument(
      'd:sync-collection',
      `<d:sync-token>${escapeXml(syncToken)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop>`,
    );
    try {
      return await client.multistatus(url, 'REPORT', body);
    } catch (error) {
      if (STALE_TOKEN.some((status) => isDavFailure(error, status))) return undefined;
      throw error;
    }
  }

  /** The etag of every object, by address. */
  async function listed({ client, url }: CollectionRequest<unknown>) {
    const found = await client.multistatus(url, 'PROPFIND', propfindBody(['d:getetag']), {
      depth: '1',
    });
    return new Map(
      found.entries
        .filter((entry) => !entry.href.endsWith('/') && etagOf(entry) !== '')
        .map((entry) => [entry.href, etagOf(entry)]),
    );
  }

  async function read<Value>(request: CollectionRequest<Value>): Promise<CollectionContent<Value>> {
    const before = entries.get(request.key);
    const { token, syncs } = await probe(request);
    if (before && token !== undefined && before.token === token) {
      keep(request.key, before);
      return { objects: before.objects as Map<string, CachedObject<Value>>, changed: [] };
    }

    const etags = new Map(before?.etags);
    let syncToken: string | undefined;
    const gone: string[] = [];
    let stale: string[] | undefined;
    if (syncs) {
      let answer = before?.syncToken ? await synced(request, before.syncToken) : undefined;
      const complete = answer === undefined;
      // No token, or one no longer taken: everything.
      answer ??= await synced(request, '');
      if (answer) {
        syncToken = answer.syncToken;
        const listedNow = new Set<string>();
        for (const entry of answer.entries) {
          if (entry.href.endsWith('/')) continue;
          if (entry.status === 404) gone.push(entry.href);
          else listedNow.add(entry.href);
        }
        if (complete) gone.push(...[...etags.keys()].filter((href) => !listedNow.has(href)));
        stale = [...listedNow].filter((href) => {
          const known = etags.get(href);
          const now = answer.entries.find((entry) => entry.href === href);
          return known === undefined || (now && etagOf(now) !== known);
        });
      }
    }
    if (stale === undefined) {
      const now = await listed(request);
      gone.push(...[...etags.keys()].filter((href) => !now.has(href)));
      stale = [...now].filter(([href, etag]) => etags.get(href) !== etag).map(([href]) => href);
    }

    const objects = new Map(before?.objects as Map<string, CachedObject<Value>> | undefined);
    const sizes = new Map(before?.sizes);
    for (const href of gone) {
      objects.delete(href);
      etags.delete(href);
      sizes.delete(href);
    }
    const fetched = stale.length > 0 ? await multiget(request, stale) : [];
    for (const { href, etag, data, value } of fetched) {
      etags.set(href, etag);
      sizes.set(href, data.length);
      if (value === undefined) objects.delete(href);
      else objects.set(href, { etag, value });
    }
    let bytes = 0;
    for (const size of sizes.values()) bytes += size;
    keep(request.key, { token, syncToken, objects, etags, sizes, bytes });
    return { objects, changed: [...gone, ...fetched.map(({ href }) => href)] };
  }

  return {
    /** What the collection holds. Calls made meanwhile share the answer. */
    get<Value>(request: CollectionRequest<Value>): Promise<CollectionContent<Value>> {
      let running = pending.get(request.key);
      if (!running) {
        running = read(request).finally(() => pending.delete(request.key));
        pending.set(request.key, running);
      }
      return running as Promise<CollectionContent<Value>>;
    },

    has: (key: string) => entries.has(key),

    /** Something was written there: the next reading asks what changed. */
    touched(key: string) {
      const entry = entries.get(key);
      if (entry) entry.token = undefined;
    },

    /** Forgets the collections of a connection (its keys begin with its id). */
    forget(prefix: string) {
      for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key);
    },
  };
}

export type CollectionCache = ReturnType<typeof createCollectionCache>;
