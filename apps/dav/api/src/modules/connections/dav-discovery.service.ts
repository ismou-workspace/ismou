import { GuardedFetchError } from '@ismou-workspace/server-kit';
import { createDavClient, type DavClient } from './dav.client';
import { DavFailure, isDavFailure } from './dav-errors';
import { childNames, hrefOf } from './dav-props';
import { ICLOUD_ADDRESSES, isIcloudHost, type ServerKind } from './server-kinds';

/** Where a server holds each service; `null`: it offers none. */
export interface DiscoveredServer {
  contactsUrl: string | null;
  calendarsUrl: string | null;
  filesUrl: string | null;
  principalUrl: string | null;
  /** The calendar server emails an event's guests itself (RFC 6638). */
  autoSchedule: boolean;
}

/** Why a server couldn't be connected. */
export class DiscoveryError extends Error {
  override readonly name = 'DiscoveryError';
  readonly reason: 'password' | 'silent' | 'nothing' | 'private';

  constructor(reason: DiscoveryError['reason']) {
    super(`The server couldn’t be connected: ${reason}.`);
    this.reason = reason;
  }
}

export interface ServerAccount {
  kind: ServerKind;
  /** As typed; `''` for iCloud. */
  address: string;
  username: string;
  password: string;
}

/** An address as typed, as a URL: `https://` added, the pages of a web interface removed. */
export function cleanAddress(text: string): URL | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
      return undefined;
    }
    url.pathname = url.pathname.replace(/\/(index\.php|apps)(\/.*)?$/, '/');
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    url.search = '';
    url.hash = '';
    return url;
  } catch {
    return undefined;
  }
}

/** Where the password of an account may go. */
export function permittedBy(kind: ServerKind, address: string): (url: URL) => boolean {
  if (kind === 'icloud') return (url) => url.protocol === 'https:' && isIcloudHost(url.hostname);
  const home = cleanAddress(address);
  return (url) =>
    home !== undefined &&
    url.host === home.host &&
    ['https:', home.protocol].includes(url.protocol);
}

const isPrivate = (error: unknown): boolean => {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof GuardedFetchError) return cause.reason !== 'too-large';
  }
  return false;
};

/** The service's home: the principal's, from the first of `starts` that names one. */
async function homeOf(
  client: DavClient,
  starts: readonly string[],
  property: 'c:calendar-home-set' | 'cr:addressbook-home-set',
): Promise<{ home: string; principal: string }> {
  let failure: unknown = new DavFailure(404, 'No principal.');
  for (const start of starts) {
    try {
      const [entry] = await client.propfind(start, ['d:current-user-principal'], '0');
      const principal = entry && hrefOf(entry.props.currentUserPrincipal, entry.href);
      if (!principal) continue;
      const [found] = await client.propfind(principal, [property], '0');
      const value =
        property === 'c:calendar-home-set'
          ? found?.props.calendarHomeSet
          : found?.props.addressbookHomeSet;
      const home = found && hrefOf(value, found.href);
      if (home) return { home, principal };
    } catch (error) {
      failure = error;
      // A refused password is the answer, wherever it came from.
      if (isDavFailure(error, 401)) break;
    }
  }
  throw failure;
}

/** Whether the calendars say they schedule: unsaid, nobody is emailed. */
async function schedules(client: DavClient, home: string): Promise<boolean> {
  try {
    const response = await client.ask(home, { method: 'OPTIONS' });
    await response.body?.cancel();
    return /(^|[\s,])calendar-auto-schedule($|[\s,])/.test(response.headers.get('dav') ?? '');
  } catch {
    return false;
  }
}

/** Whether the address is a folder of files: no calendar, address book or principal. */
async function folderAt(client: DavClient, url: string): Promise<string> {
  const [entry] = await client.propfind(url, ['d:resourcetype'], '0');
  const types = childNames(entry?.props.resourcetype);
  const isFolder =
    types.includes('collection') &&
    !types.some((type) => ['calendar', 'addressbook', 'principal'].includes(type));
  if (!isFolder) throw new DavFailure(404, 'Not a folder of files.');
  return url;
}

export interface DavDiscoveryOptions {
  /** The guarded fetch of XML: ten seconds a request. */
  fetch: typeof fetch;
}

/** Finds where a server holds contacts, calendars and files, by signing in. */
export function createDavDiscovery({ fetch }: DavDiscoveryOptions) {
  return {
    async discover({
      kind,
      address,
      username,
      password,
    }: ServerAccount): Promise<DiscoveredServer> {
      const home = kind === 'icloud' ? undefined : cleanAddress(address);
      if (kind !== 'icloud' && !home) throw new DiscoveryError('silent');
      const client = createDavClient({
        fetch,
        username,
        password,
        permits: permittedBy(kind, address),
      });
      const at = (path: string) => new URL(path, home).href;
      const starts = (service: 'carddav' | 'caldav') => {
        if (kind === 'icloud') {
          return [service === 'carddav' ? ICLOUD_ADDRESSES.contacts : ICLOUD_ADDRESSES.calendar];
        }
        if (kind === 'nextcloud') return [at('remote.php/dav/')];
        return [new URL(`/.well-known/${service}`, home).href, at('.')];
      };

      const [contacts, calendar] = await Promise.allSettled([
        homeOf(client, starts('carddav'), 'cr:addressbook-home-set'),
        homeOf(client, starts('caldav'), 'c:calendar-home-set'),
      ]);
      const principal =
        (calendar.status === 'fulfilled' && calendar.value.principal) ||
        (contacts.status === 'fulfilled' && contacts.value.principal) ||
        null;
      const [files] = await Promise.allSettled([
        kind === 'icloud'
          ? Promise.reject(new DavFailure(404, 'iCloud offers no files.'))
          : folderAt(
              client,
              kind === 'nextcloud'
                ? // Nextcloud names folders after the user's id, which may not be the login.
                  at(`remote.php/dav/files/${userIdOf(principal) ?? encodeURIComponent(username)}/`)
                : at('.'),
            ),
      ]);

      const outcomes = [contacts, calendar, ...(kind === 'icloud' ? [] : [files])];
      const failures = outcomes.flatMap((outcome) =>
        outcome.status === 'rejected' ? [outcome.reason as unknown] : [],
      );
      if (failures.some((error) => isDavFailure(error, 401))) throw new DiscoveryError('password');
      if (failures.length === outcomes.length) {
        if (failures.some(isPrivate)) throw new DiscoveryError('private');
        const silent = failures.every((error) => isDavFailure(error, 0));
        throw new DiscoveryError(silent ? 'silent' : 'nothing');
      }
      const calendarsUrl = calendar.status === 'fulfilled' ? calendar.value.home : null;
      return {
        contactsUrl: contacts.status === 'fulfilled' ? contacts.value.home : null,
        calendarsUrl,
        autoSchedule: calendarsUrl !== null && (await schedules(client, calendarsUrl)),
        filesUrl: files.status === 'fulfilled' ? files.value : null,
        principalUrl: principal,
      };
    },
  };
}

const userIdOf = (principal: string | null) =>
  principal ? /\/principals\/users\/([^/]+)\/?$/.exec(principal)?.[1] : undefined;

export type DavDiscovery = ReturnType<typeof createDavDiscovery>;
