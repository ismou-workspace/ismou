/** The kinds of servers a person connects, and the services a connection may bring. */
export const SERVER_KINDS = ['nextcloud', 'icloud', 'other'] as const;
export type ServerKind = (typeof SERVER_KINDS)[number];

export const DAV_SERVICES = ['contacts', 'calendar', 'files'] as const;
export type DavService = (typeof DAV_SERVICES)[number];

/** As people see each kind, where they name it themselves (`other` is named after its host). */
export const SERVER_KIND_NAMES: Readonly<Record<Exclude<ServerKind, 'other'>, string>> = {
  nextcloud: 'Nextcloud',
  icloud: 'iCloud',
};

export const serverIconPath = (kind: ServerKind) => `/icons/${kind}.svg` as const;

/** iCloud has no address to give: Apple's. It offers no files. */
export const ICLOUD_ADDRESSES = {
  contacts: 'https://contacts.icloud.com/',
  calendar: 'https://caldav.icloud.com/',
} as const;

/** Where an iCloud account's requests may go. */
export const isIcloudHost = (hostname: string) => hostname.endsWith('.icloud.com');
