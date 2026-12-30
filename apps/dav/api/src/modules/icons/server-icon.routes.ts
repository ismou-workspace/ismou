import { createSvgImageRoutes } from '@ismou-workspace/server-kit';
import { DAV_PATHS } from '../../dav.paths';
import { SERVER_ICONS } from './server-icons';

/** The icon of each kind of server, public: other apps show it as the source's. */
export const createServerIconRoutes = () =>
  createSvgImageRoutes({
    path: DAV_PATHS.serverIcon,
    find: ({ file }) =>
      file !== undefined && Object.hasOwn(SERVER_ICONS, file) ? SERVER_ICONS[file] : undefined,
  });
