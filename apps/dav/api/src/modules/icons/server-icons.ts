/** Drawn for Ismou: no server's own logo. */
const tile = (fill: string, drawing: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" width="48" height="48"><rect width="48" height="48" rx="12.96" fill="${fill}"/>${drawing}</svg>`;

const cloud = (color: string) =>
  `<path d="M15 34a8 8 0 0 1-1-15.9A11 11 0 0 1 35 20a7 7 0 0 1-1 14z" fill="${color}"/>`;

const stack = (color: string) =>
  `<g fill="${color}"><rect x="10" y="11" width="28" height="11" rx="4"/><rect x="10" y="26" width="28" height="11" rx="4"/></g><g fill="#fff"><circle cx="16" cy="16.5" r="2"/><circle cx="16" cy="31.5" r="2"/></g>`;

export const SERVER_ICONS: Readonly<Record<string, string>> = {
  'nextcloud.svg': tile('#D9E8FF', cloud('#2F6FD6')),
  'icloud.svg': tile('#ECEEF2', cloud('#7C879B')),
  'other.svg': tile('#ECEEF2', stack('#4A5468')),
};

/** The app's own icon (`icon.svg` of the repository is the same). */
export const DAV_ICON = SERVER_ICONS['other.svg'] as string;
