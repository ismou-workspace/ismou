import {
  AppIdSchema,
  DelegablePermissionSchema,
  isBrowserExtensionOriginOf,
  NativeRedirectUriSchema,
} from '@ismou-workspace/contracts';
import { z } from 'zod';

/* Native clients as a core enrolls them (the platform's `NATIVE_SESSION` is how they sign in to apps). */

export { isBrowserExtensionOriginOf, NativeRedirectUriSchema };

/**
 * Everything a core needs to enroll a native client: the core declares its own (Ismou for
 * Android), and an app declares its companions in its manifest (`nativeClients`).
 */
export const NativeClientManifestSchema = z.strictObject({
  kind: z.literal('native'),
  /** Its OAuth `client_id`: one id for apps and native clients alike. */
  id: AppIdSchema,
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(280).optional(),
  /**
   * The most it may ever ask an account for: core permissions and type permissions of types
   * the enrolled apps declare.
   */
  permissions: z.array(DelegablePermissionSchema).min(1),
  /**
   * The enrolled apps whose own API it calls, through native sessions (`NATIVE_SESSION`). The
   * account allows them what they ask for on the client's consent screen.
   */
  apps: z.array(AppIdSchema).max(16).optional(),
  /** Where the authorization server sends the browser back to the device. */
  redirectUris: z.array(NativeRedirectUriSchema).min(1).max(8),
});

export type NativeClientManifest = z.infer<typeof NativeClientManifestSchema>;

/** An enrolled native client, as the core keeps it. */
export const EnrolledNativeClientSchema = z.object({
  id: AppIdSchema,
  name: z.string(),
  description: z.string().nullable(),
  permissions: z.array(DelegablePermissionSchema),
  redirectUris: z.array(NativeRedirectUriSchema),
  enrolledAt: z.iso.datetime(),
  /** Set once suspended or dropped: it signs nobody in until enrolled again. */
  removedAt: z.iso.datetime().nullable(),
});

export type EnrolledNativeClient = z.infer<typeof EnrolledNativeClientSchema>;
