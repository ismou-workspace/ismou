/* The XML the bridge writes. What it reads is parsed by `tsdav`. */

export const XML_NAMESPACES = {
  d: 'DAV:',
  c: 'urn:ietf:params:xml:ns:caldav',
  cr: 'urn:ietf:params:xml:ns:carddav',
  cs: 'http://calendarserver.org/ns/',
  ic: 'http://apple.com/ns/ical/',
  oc: 'http://owncloud.org/ns',
  nc: 'http://nextcloud.org/ns',
} as const;

const DECLARATIONS = Object.entries(XML_NAMESPACES)
  .map(([prefix, uri]) => `xmlns:${prefix}="${uri}"`)
  .join(' ');

export const escapeXml = (value: string) =>
  value
    // What XML 1.0 can't hold at all.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it removes.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** A document of the root element, every namespace declared on it. */
export const xmlDocument = (root: string, content: string) =>
  `<?xml version="1.0" encoding="utf-8"?><${root} ${DECLARATIONS}>${content}</${root}>`;

/** Elements asked for, by prefixed name. */
export const emptyElements = (names: readonly string[]) =>
  names.map((name) => `<${name}/>`).join('');

export const propfindBody = (props: readonly string[]) =>
  xmlDocument('d:propfind', `<d:prop>${emptyElements(props)}</d:prop>`);
