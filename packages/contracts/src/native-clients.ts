import { z } from 'zod';

/**
 * Native clients: apps installed on a device (the Ismou mobile apps) signing accounts in with the
 * core's authorization server as public clients (RFC 8252). They keep no secret, provide no
 * entity and have no address: they only consume entities, through the core's API, with an
 * account's access token, and an app's own API through native sessions. A core enrolls them:
 * its own declarations (its built-in Android apps) and the declarations apps make in their
 * manifests (`nativeClients`), updated and dropped with what declares them.
 */

/** The OpenID scope a native client asks for to keep a refresh token past the browser session. */
export const OFFLINE_ACCESS_SCOPE = 'offline_access';

/**
 * A redirect URI of a native client, exact. An app on a device: a private-use URI scheme, reverse
 * domain name of something its publisher controls, then a single-slash path (RFC 8252 §7.1):
 * `net.ismou.drive:/oauth`. A browser extension: the claimed HTTPS address its browser intercepts
 * for it (RFC 8252 §7.2), never a page of the web: Chromium's `https://<extension id>.chromiumapp.org/…`
 * (32 letters a to p), Firefox's `https://<SHA-1 of the add-on id>.extensions.allizom.org/…`.
 */
export const NativeRedirectUriSchema = z
  .string()
  .max(200)
  .regex(
    /^(?:[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:\/(?!\/)|https:\/\/(?:[a-p]{32}\.chromiumapp\.org|[0-9a-f]{40}\.extensions\.allizom\.org)\/)[A-Za-z0-9._~/-]*$/,
    "Expected a private-use URI scheme (reverse domain name) and a single-slash path, or a browser extension's own address",
  );

const CHROMIUM_REDIRECT = /^https:\/\/([a-p]{32})\.chromiumapp\.org\//;
const FIREFOX_REDIRECT = /^https:\/\/[0-9a-f]{40}\.extensions\.allizom\.org\//;
const FIREFOX_EXTENSION_ORIGIN = /^moz-extension:\/\/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Whether a request's `Origin` is the browser extension a redirect URI is the address of: a
 * browser extension calls the authorization server from its own origin. Chromium's names the
 * extension (`chrome-extension://<id>`). Firefox's is a UUID drawn at each install
 * (`moz-extension://<uuid>`), which no redirect URI can name: any of them.
 */
export function isBrowserExtensionOriginOf(redirectUri: string, origin: string): boolean {
  const chromium = CHROMIUM_REDIRECT.exec(redirectUri);
  if (chromium) return origin === `chrome-extension://${chromium[1]}`;
  return FIREFOX_REDIRECT.test(redirectUri) && FIREFOX_EXTENSION_ORIGIN.test(origin);
}

/**
 * Native sessions: how a native client calls an app's own API (Artemis, the assistant) for an
 * account, with an app session of that app as a browser has one. Two token exchanges (RFC 8693)
 * of `ENTITY_GRANT`'s grant type, told apart by their parameters:
 *
 * 1. The native client exchanges an account's access token it holds (`subject_token_type` an
 *    access token, `audience` the app's id) for a **session code**: opaque, for that app alone,
 *    used once, lasting `codeTtlSeconds`.
 * 2. It posts the code to the app (`APP_PROTOCOL_PATHS.nativeSessions`). The app's server, as
 *    itself (`private_key_jwt`), exchanges it (`subject_token_type` a session code) for tokens of
 *    its own for the account: access, refresh and ID tokens, like a sign-in's, in a grant bound
 *    to the native client's. It keeps them in an app session, and answers the native client that
 *    session's token, sent as `Authorization: Bearer` from then on.
 *
 * The native client's grant ending (the account removed from the device, revoked, expired) ends
 * the grants of its sessions: the core tells each app (back-channel logout, their `sid`).
 */
export const NATIVE_SESSION = {
  grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
  /** `subject_token_type` of the first exchange: the account's access token the client holds. */
  accessTokenType: 'urn:ietf:params:oauth:token-type:access_token',
  /**
   * `issued_token_type` of the first exchange (and `requested_token_type`, when sent),
   * `subject_token_type` of the second: a session code.
   */
  codeType: 'urn:ismou:params:oauth:token-type:native-session-code',
  /** The first exchange's parameter naming the app: its id (RFC 8693's `audience`). */
  audienceParam: 'audience',
  /** How long a session code lasts. */
  codeTtlSeconds: 60,
} as const;

/** `POST APP_PROTOCOL_PATHS.nativeSessions`: the session code a native client got for the app. */
export const NativeSessionRequestSchema = z.object({
  code: z.string().min(1).max(200),
});

export type NativeSessionRequest = z.infer<typeof NativeSessionRequestSchema>;

/**
 * The app session opened for a native client: its token (`Authorization: Bearer`), until when
 * it lasts at most. A `401` before then means it ended: the client opens another.
 */
export const NativeSessionSchema = z.object({
  token: z.string().min(1),
  expiresAt: z.iso.datetime(),
});

export type NativeSession = z.infer<typeof NativeSessionSchema>;
