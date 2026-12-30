import {
  APP_PROTOCOL_PATHS,
  type AppSessionState,
  appEndpointWith,
  CORE_PROTOCOL_PATHS,
  coreSettingsUrl,
  ENROLL_PARAM,
} from '@ismou-workspace/contracts';
import { Hono } from 'hono';
import { DAV_PATHS } from './dav.paths';

export interface DavHomeRoutesOptions {
  appUrl: string;
  coreUrl: string;
  /** The platform's routes: they know whether the core knows the app. */
  platformRoutes: Pick<Hono, 'request'>;
}

/**
 * The bridge has no page of its own: opening it leads to its page in the core's Settings, or,
 * while the core doesn't know it, to the review that enrolls it.
 */
export function createDavHomeRoutes({ appUrl, coreUrl, platformRoutes }: DavHomeRoutesOptions) {
  async function isEnrolled() {
    const response = await platformRoutes.request(APP_PROTOCOL_PATHS.session);
    // The core out of reach: the settings page says more than an error here would.
    if (!response.ok) return true;
    return ((await response.json()) as AppSessionState).status !== 'unenrolled';
  }

  return new Hono().get(DAV_PATHS.root, async (context) =>
    context.redirect(
      (await isEnrolled())
        ? coreSettingsUrl(coreUrl, { place: 'sources', appId: 'dav' })
        : appEndpointWith(coreUrl, CORE_PROTOCOL_PATHS.adminAppsPage, ENROLL_PARAM, appUrl),
    ),
  );
}
