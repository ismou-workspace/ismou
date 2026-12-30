/** The routes of the bridge. */
export const DAV_PATHS = {
  /** GET: the page of this source in the core's Settings, or its enrollment there. */
  root: '/',
  /** GET: the icon of a kind of server (`nextcloud.svg`...), public. */
  serverIcon: '/icons/:file',
} as const;
