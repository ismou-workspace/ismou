import { davRequest } from 'tsdav';
import { DavFailure } from './dav-errors';
import { propfindBody } from './dav-xml';

/*
 * One account on one server: its password goes to the hosts it was given for, and to no other,
 * whatever an address or a redirect says.
 */

const REDIRECTS = [301, 302, 307, 308];
const MAX_REDIRECTS = 5;

export interface DavClientOptions {
  /** The guarded fetch: its limits and timeouts are those of the request. */
  fetch: typeof fetch;
  username: string;
  password: string;
  /** Whether the password may go there. */
  permits: (url: URL) => boolean;
  /** Told how the server took the password. */
  onAnswer?: (status: number) => void;
}

/** One `<response>` of a `207 Multi-Status`. */
export interface DavEntry {
  /** Absolute. */
  href: string;
  status: number;
  /** Its properties, by name, without their namespace prefix. */
  props: Record<string, unknown>;
}

export interface Multistatus {
  entries: DavEntry[];
  syncToken: string | undefined;
}

export interface DavRequestInit extends Omit<RequestInit, 'headers'> {
  headers?: Record<string, string>;
}

const basic = (username: string, password: string) =>
  `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;

const replayable = (body: unknown) =>
  body === undefined || body === null || typeof body === 'string';

export function createDavClient({
  fetch,
  username,
  password,
  permits,
  onAnswer,
}: DavClientOptions) {
  const authorization = basic(username, password);

  async function send(url: URL, init: DavRequestInit): Promise<Response> {
    if (!permits(url)) {
      throw new DavFailure(0, `The server sent the bridge elsewhere (${url.host}).`);
    }
    try {
      return await fetch(url, { ...init, headers: { ...init.headers, authorization } });
    } catch (error) {
      throw new DavFailure(0, 'The server isn’t answering.', { cause: error });
    }
  }

  /** The answer, redirects followed within the permitted hosts. Any status is an answer. */
  async function request(url: string, init: DavRequestInit = {}): Promise<Response> {
    let target = new URL(url);
    let response = await send(target, init);
    for (let hops = 0; hops < MAX_REDIRECTS; hops += 1) {
      const location = response.headers.get('location');
      if (!REDIRECTS.includes(response.status) || !location || !replayable(init.body)) break;
      await response.body?.cancel();
      target = new URL(location, target);
      response = await send(target, init);
    }
    onAnswer?.(response.status);
    return response;
  }

  /** The answer, when the server accepted: a `DavFailure` otherwise. */
  async function ask(url: string, init: DavRequestInit = {}): Promise<Response> {
    const response = await request(url, init);
    if (response.ok) return response;
    await response.body?.cancel();
    throw new DavFailure(response.status, `The server answered ${response.status}.`);
  }

  /** A request answered with a `207`: the parsed responses, and the sync token if any. */
  async function multistatus(
    url: string,
    method: string,
    body: string,
    headers: Record<string, string> = {},
  ): Promise<Multistatus> {
    let answered: Response | undefined;
    const results = await davRequest({
      url,
      init: {
        // `tsdav` types the methods it knows; WebDAV has more.
        method: method as 'PROPFIND',
        headers: { 'content-type': 'application/xml; charset=utf-8', ...headers },
        body,
      },
      // The body is written already: nothing for `tsdav` to convert.
      convertIncoming: false,
      fetch: (async (input: string, init: RequestInit) => {
        answered = await ask(String(input), {
          ...(init as DavRequestInit),
          headers: Object.fromEntries(new Headers(init.headers)),
        });
        return answered;
      }) as typeof fetch,
    });
    const first = results[0] as { raw?: unknown; parseError?: string } | undefined;
    if (!answered || first?.parseError) {
      throw new DavFailure(502, 'The server answered something unreadable.');
    }
    const raw = first?.raw as { multistatus?: { syncToken?: unknown } } | undefined;
    if (!raw?.multistatus) throw new DavFailure(502, 'The server answered something unreadable.');
    const token = raw.multistatus.syncToken;
    return {
      entries: results.flatMap((result) => {
        const { href, status, props } = result as {
          href?: string;
          status?: number;
          props?: Record<string, unknown>;
        };
        if (!href) return [];
        try {
          return [{ href: new URL(href, url).href, status: status ?? 0, props: props ?? {} }];
        } catch {
          return [];
        }
      }),
      syncToken: typeof token === 'string' ? token : undefined,
    };
  }

  return {
    request,
    ask,
    multistatus,

    /** The properties of a collection or a file (`0`), or of it and what it holds (`1`). */
    async propfind(url: string, props: readonly string[], depth: '0' | '1'): Promise<DavEntry[]> {
      const { entries } = await multistatus(url, 'PROPFIND', propfindBody(props), { depth });
      return entries;
    },
  };
}

export type DavClient = ReturnType<typeof createDavClient>;
