/*
 * A CalDAV, CardDAV and WebDAV server in memory, given to the bridge as its `fetch`. Its answers
 * take their form from RFC 4918, 4791, 6352 and 6578 and the servers' public documentation.
 */

export type FakeKind = 'nextcloud' | 'icloud' | 'plain';

export interface FakeDavOptions {
  kind?: FakeKind;
  username?: string;
  password?: string;
  /** Without `sync-collection`: the bridge compares etags. */
  sync?: boolean;
  /** A `plain` server that emails guests itself. */
  autoSchedule?: boolean;
}

export interface Resource {
  /** Decoded; a collection's ends with `/`. */
  path: string;
  collection: boolean;
  type?: 'calendar' | 'addressbook' | 'principal';
  body: Uint8Array;
  contentType: string;
  etag: string;
  modified: Date;
  fileid: number;
  displayName?: string;
  color?: string;
  components?: string[];
  writable?: boolean;
  source?: string;
}

export interface FakeRequest {
  method: string;
  url: string;
  /** Decoded. */
  path: string;
  headers: Record<string, string>;
  body: string;
}

const ORIGINS = {
  nextcloud: 'https://cloud.example.com',
  icloud: 'https://caldav.icloud.com',
  plain: 'https://dav.example.com',
} as const;

const xmlEscape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const NS =
  'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cr="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/" xmlns:ic="http://apple.com/ns/ical/" xmlns:oc="http://owncloud.org/ns" xmlns:nc="http://nextcloud.org/ns"';

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

const unescaped = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const parentOf = (path: string) => path.replace(/[^/]+\/?$/, '');

export function createFakeDav({
  kind = 'nextcloud',
  username = 'ada',
  password = 'app-password',
  sync = true,
  autoSchedule = false,
}: FakeDavOptions = {}) {
  const origin = ORIGINS[kind];
  const root = kind === 'nextcloud' ? '/remote.php/dav' : kind === 'icloud' ? '' : '/dav';
  const principal =
    kind === 'icloud' ? '/1234/principal/' : `${root}/principals/users/${username}/`;
  const calendars = kind === 'icloud' ? '/1234/calendars/' : `${root}/calendars/${username}/`;
  const addressBooks =
    kind === 'icloud' ? '/1234/carddavhome/' : `${root}/addressbooks/users/${username}/`;
  const files = kind === 'icloud' ? undefined : `${root}/files/${username}/`;
  const trash = kind === 'nextcloud' ? `${root}/trashbin/${username}/trash/` : undefined;

  const resources = new Map<string, Resource>();
  const requests: FakeRequest[] = [];
  /** By collection: what changed, in order, for `sync-collection`. */
  const changes = new Map<string, { path: string; deleted: boolean }[]>();
  let count = 0;
  const state = { password, offline: false, refuseWrites: undefined as number | undefined };
  const trashed = new Map<string, { location: string; deletedAt: number }>();

  const note = (path: string, deleted: boolean) => {
    const parent = parentOf(path);
    changes.set(parent, [...(changes.get(parent) ?? []), { path, deleted }]);
  };

  function put(path: string, fields: Partial<Resource> = {}): Resource {
    count += 1;
    const resource: Resource = {
      path,
      collection: path.endsWith('/'),
      body: new Uint8Array(),
      contentType: 'application/octet-stream',
      etag: `"${count}"`,
      modified: new Date(Date.UTC(2026, 0, 1, 0, count)),
      fileid: count,
      ...fields,
    };
    resources.set(path, resource);
    note(path, false);
    return resource;
  }

  put(`${root}/`);
  put(principal, { type: 'principal' });
  put(calendars);
  put(addressBooks);
  if (files) put(files);
  if (trash) put(trash);

  const byPath = (path: string) =>
    resources.get(path) ?? resources.get(`${path}/`) ?? resources.get(path.replace(/\/$/, ''));
  const childrenOf = (path: string) =>
    [...resources.values()].filter((entry) => entry.path !== path && parentOf(entry.path) === path);
  const descendantsOf = (path: string) =>
    [...resources.values()].filter((entry) => entry.path !== path && entry.path.startsWith(path));

  const tokenOf = (path: string) => `http://fake/sync/${(changes.get(path) ?? []).length}`;

  function propsOf(resource: Resource): string {
    const type = [
      resource.collection ? '<d:collection/>' : '',
      resource.type === 'calendar' ? (resource.source ? '<cs:subscribed/>' : '<c:calendar/>') : '',
      resource.type === 'addressbook' ? '<cr:addressbook/>' : '',
      resource.type === 'principal' ? '<d:principal/>' : '',
    ].join('');
    const home =
      resource.path === principal
        ? `<c:calendar-home-set><d:href>${calendars}</d:href></c:calendar-home-set><cr:addressbook-home-set><d:href>${addressBooks}</d:href></cr:addressbook-home-set><c:calendar-user-address-set><d:href>mailto:${username}@example.com</d:href><d:href>${principal}</d:href></c:calendar-user-address-set><c:schedule-default-calendar-URL><d:href>${calendars}personal/</d:href></c:schedule-default-calendar-URL>`
        : '';
    const privileges =
      resource.writable === false
        ? '<d:privilege><d:read/></d:privilege>'
        : '<d:privilege><d:read/></d:privilege><d:privilege><d:write-content/></d:privilege>';
    const reports = sync
      ? '<d:supported-report><d:report><d:sync-collection/></d:report></d:supported-report>'
      : '';
    return [
      `<d:resourcetype>${type}</d:resourcetype>`,
      `<d:displayname>${xmlEscape(resource.displayName ?? '')}</d:displayname>`,
      `<d:getetag>${xmlEscape(resource.etag)}</d:getetag>`,
      `<d:getcontenttype>${xmlEscape(resource.contentType)}</d:getcontenttype>`,
      `<d:getlastmodified>${resource.modified.toUTCString()}</d:getlastmodified>`,
      resource.collection ? '' : `<d:getcontentlength>${resource.body.length}</d:getcontentlength>`,
      `<d:current-user-principal><d:href>${principal}</d:href></d:current-user-principal>`,
      `<d:current-user-privilege-set>${privileges}</d:current-user-privilege-set>`,
      `<d:supported-report-set>${reports}</d:supported-report-set>`,
      sync ? `<d:sync-token>${tokenOf(resource.path)}</d:sync-token>` : '',
      `<cs:getctag>${tokenOf(resource.path)}</cs:getctag>`,
      resource.color ? `<ic:calendar-color>${resource.color}</ic:calendar-color>` : '',
      resource.components
        ? `<c:supported-calendar-component-set>${resource.components
            .map((name) => `<c:comp name="${name}"/>`)
            .join('')}</c:supported-calendar-component-set>`
        : '',
      kind === 'nextcloud'
        ? `<oc:fileid>${resource.fileid}</oc:fileid><oc:size>${
            resource.collection
              ? descendantsOf(resource.path).reduce((total, entry) => total + entry.body.length, 0)
              : resource.body.length
          }</oc:size>`
        : '',
      kind === 'nextcloud' && resource.collection
        ? `<nc:contained-folder-count>${childrenOf(resource.path).filter((entry) => entry.collection).length}</nc:contained-folder-count><nc:contained-file-count>${childrenOf(resource.path).filter((entry) => !entry.collection).length}</nc:contained-file-count>`
        : '',
      kind === 'nextcloud' && !resource.collection && resource.contentType.startsWith('image/')
        ? '<nc:has-preview>true</nc:has-preview>'
        : '',
      resource.path === files ? '<d:quota-used-bytes>1234</d:quota-used-bytes>' : '',
      trashed.has(resource.path)
        ? `<nc:trashbin-original-location>${xmlEscape(trashed.get(resource.path)?.location ?? '')}</nc:trashbin-original-location><nc:trashbin-deletion-time>${trashed.get(resource.path)?.deletedAt}</nc:trashbin-deletion-time><nc:trashbin-filename>${xmlEscape(trashed.get(resource.path)?.location.split('/').filter(Boolean).at(-1) ?? '')}</nc:trashbin-filename>`
        : '',
      home,
    ].join('');
  }

  const response = (path: string, props: string) =>
    `<d:response><d:href>${encodePath(path)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const gone = (path: string) =>
    `<d:response><d:href>${encodePath(path)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`;
  const multistatus = (content: string, token = '') =>
    new Response(
      `<?xml version="1.0" encoding="utf-8"?><d:multistatus ${NS}>${content}${token ? `<d:sync-token>${token}</d:sync-token>` : ''}</d:multistatus>`,
      { status: 207, headers: { 'content-type': 'application/xml; charset=utf-8' } },
    );
  const status = (code: number, headers: Record<string, string> = {}) =>
    new Response(null, { status: code, headers });

  const withData = (resource: Resource) => {
    const text = xmlEscape(new TextDecoder().decode(resource.body));
    const tag = resource.path.endsWith('.vcf') ? 'cr:address-data' : 'c:calendar-data';
    return response(resource.path, `${propsOf(resource)}<${tag}>${text}</${tag}>`);
  };

  function report(resource: Resource, body: string): Response {
    if (body.includes('sync-collection')) {
      if (!sync) return status(403);
      const token = /<d:sync-token>([^<]*)<\/d:sync-token>/.exec(body)?.[1] ?? '';
      const since = token ? Number(token.split('/').at(-1)) : 0;
      const log = changes.get(resource.path) ?? [];
      if (since > log.length) {
        return new Response(`<d:error ${NS}><d:valid-sync-token/></d:error>`, { status: 403 });
      }
      // An initial sync is everything there is; a later one, what changed since.
      const latest = new Map(
        token
          ? log.slice(since).map((entry) => [entry.path, entry.deleted])
          : childrenOf(resource.path).map((entry) => [entry.path, false]),
      );
      return multistatus(
        [...latest]
          .map(([path, deleted]) => {
            const entry = resources.get(path);
            if (deleted || !entry) return gone(path);
            return response(path, `<d:getetag>${xmlEscape(entry.etag)}</d:getetag>`);
          })
          .join(''),
        tokenOf(resource.path),
      );
    }
    if (body.includes('multiget')) {
      const hrefs = [...body.matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((match) =>
        decodeURIComponent(match[1] ?? ''),
      );
      return multistatus(
        hrefs
          .map((path) => {
            const entry = resources.get(path);
            return entry ? withData(entry) : gone(path);
          })
          .join(''),
      );
    }
    if (body.includes('calendar-query')) {
      // Every object: the bridge filters what it expands itself.
      return multistatus(
        childrenOf(resource.path)
          .filter((entry) => !entry.collection)
          .map(withData)
          .join(''),
      );
    }
    return status(501);
  }

  function remove(path: string) {
    for (const entry of [...descendantsOf(path), resources.get(path)]) {
      if (!entry) continue;
      resources.delete(entry.path);
      note(entry.path, true);
    }
  }

  function transfer(source: Resource, destination: string, move: boolean) {
    const rename = (path: string) => destination + path.slice(source.path.length);
    for (const entry of [source, ...descendantsOf(source.path)]) {
      const to = entry === source ? destination : rename(entry.path);
      put(to, { ...entry, path: to, fileid: move ? entry.fileid : ++count, etag: `"${++count}"` });
    }
    if (move) remove(source.path);
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = decodeURIComponent(url.pathname);
    const bytes = new Uint8Array(await request.arrayBuffer());
    const body = new TextDecoder().decode(bytes);
    const method = request.method;
    const headers = Object.fromEntries(request.headers);
    requests.push({ method, url: request.url, path, headers, body });
    if (state.offline) throw new TypeError('fetch failed');
    const here = kind === 'icloud' ? url.hostname.endsWith('.icloud.com') : url.origin === origin;
    if (!here) return status(404);
    if (kind === 'plain' && path.startsWith('/.well-known/')) {
      return status(301, { location: `${root}/` });
    }
    const expected = `Basic ${Buffer.from(`${username}:${state.password}`).toString('base64')}`;
    if (headers.authorization !== expected) return status(401);
    if (state.refuseWrites && !['GET', 'PROPFIND', 'REPORT', 'SEARCH'].includes(method)) {
      return status(state.refuseWrites);
    }
    const resource = byPath(path);
    const ifMatch = headers['if-match'];
    if (ifMatch && resource && resource.etag !== ifMatch) return status(412);
    if (headers['if-none-match'] === '*' && resource) return status(412);

    switch (method) {
      case 'OPTIONS':
        return status(200, {
          dav:
            kind === 'plain' && !autoSchedule
              ? '1, 2, calendar-access'
              : '1, calendar-auto-schedule',
        });
      case 'PROPFIND': {
        if (path.startsWith('/.well-known/')) return status(404);
        if (!resource) return status(404);
        const listed =
          headers.depth === '1' ? [resource, ...childrenOf(resource.path)] : [resource];
        return multistatus(listed.map((entry) => response(entry.path, propsOf(entry))).join(''));
      }
      case 'REPORT':
        return resource ? report(resource, body) : status(404);
      case 'SEARCH': {
        const under = files ?? '';
        const literal = unescaped(/<d:literal>([^<]*)<\/d:literal>/.exec(body)?.[1] ?? '');
        const found = descendantsOf(under)
          .filter((entry) => {
            if (body.includes('<d:eq>')) return String(entry.fileid) === literal;
            const name = entry.path.split('/').filter(Boolean).at(-1) ?? '';
            if (body.includes('<d:like>')) {
              const words = literal.slice(1, -1).replace(/\\(.)/g, '$1');
              return name.toLowerCase().includes(words.toLowerCase());
            }
            return !entry.collection;
          })
          .sort((left, right) => +right.modified - +left.modified);
        return multistatus(found.map((entry) => response(entry.path, propsOf(entry))).join(''));
      }
      case 'GET': {
        if (!resource || resource.collection) return status(404);
        const range = /^bytes=(\d+)-(\d*)$/.exec(headers.range ?? '');
        if (range) {
          const start = Number(range[1]);
          const end = range[2] ? Number(range[2]) : resource.body.length - 1;
          return new Response(resource.body.slice(start, end + 1), {
            status: 206,
            headers: {
              'content-type': resource.contentType,
              'content-range': `bytes ${start}-${end}/${resource.body.length}`,
            },
          });
        }
        return new Response(resource.body, {
          headers: { 'content-type': resource.contentType, etag: resource.etag },
        });
      }
      case 'PUT': {
        const made = put(resource?.path ?? path, {
          body: bytes,
          contentType: headers['content-type'] ?? 'application/octet-stream',
          ...(resource && { fileid: resource.fileid }),
        });
        return status(resource ? 204 : 201, { etag: made.etag });
      }
      case 'MKCOL':
      case 'MKCALENDAR': {
        if (resource) return status(405);
        const collection = path.endsWith('/') ? path : `${path}/`;
        if (!byPath(parentOf(collection))) return status(409);
        put(collection, {
          ...(method === 'MKCALENDAR' && {
            type: 'calendar',
            displayName: unescaped(/<d:displayname>([^<]*)</.exec(body)?.[1] ?? ''),
            color: /<ic:calendar-color>([^<]*)</.exec(body)?.[1],
            components: ['VEVENT'],
          }),
        });
        return status(201);
      }
      case 'PROPPATCH': {
        if (!resource) return status(404);
        const name = /<d:displayname>([^<]*)</.exec(body)?.[1];
        const color = /<ic:calendar-color>([^<]*)</.exec(body)?.[1];
        if (name !== undefined) resource.displayName = unescaped(name);
        if (color !== undefined) resource.color = color;
        note(resource.path, false);
        return multistatus(response(resource.path, ''));
      }
      case 'MOVE':
      case 'COPY': {
        if (!resource) return status(404);
        const to = decodeURIComponent(new URL(headers.destination ?? '', url).pathname);
        const target = resource.collection && !to.endsWith('/') ? `${to}/` : to;
        if (headers.overwrite === 'F' && byPath(target)) return status(412);
        const restored = target.startsWith(`${root}/trashbin/${username}/restore/`);
        const origin = restored ? trashed.get(resource.path) : undefined;
        if (origin) {
          transfer(resource, `${files}${origin.location}${resource.collection ? '/' : ''}`, true);
          trashed.delete(resource.path);
          return status(201);
        }
        if (!byPath(parentOf(target))) return status(409);
        if (method === 'MOVE' && trash && resource.path.startsWith(trash)) {
          trashed.delete(resource.path);
        }
        transfer(resource, target, method === 'MOVE');
        return status(201);
      }
      case 'DELETE': {
        if (!resource) return status(404);
        if (trash && files && resource.path.startsWith(files)) {
          const name = `${resource.path.split('/').filter(Boolean).at(-1)}.d${count}`;
          const to = `${trash}${name}${resource.collection ? '/' : ''}`;
          trashed.set(to, {
            location: resource.path.slice(files.length),
            deletedAt: Math.floor(Date.now() / 1000),
          });
          transfer(resource, to, true);
        } else {
          trashed.delete(resource.path);
          remove(resource.path);
        }
        return status(204);
      }
      default:
        return status(405);
    }
  }

  return {
    origin,
    root,
    principal,
    calendars,
    addressBooks,
    files,
    trash,
    resources,
    requests,
    state,
    put,
    remove,
    /** A server that lost its history: older sync tokens are refused. */
    forgetHistory: (path: string) => void changes.set(path, []),
    /** The requests made, as `METHOD /path`. */
    log: () => requests.map(({ method, path }) => `${method} ${path}`),
    fetch: (async (input: string | URL | Request, init?: RequestInit) =>
      handle(new Request(input, init as RequestInit))) as typeof fetch,
    // Another server is given by the folder of its files.
    address: kind === 'icloud' ? '' : kind === 'plain' ? `${origin}${files}` : origin,
  };
}

export type FakeDav = ReturnType<typeof createFakeDav>;
