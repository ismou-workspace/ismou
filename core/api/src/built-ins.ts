import {
  type BuiltInApp,
  BuiltInAppSchema,
  type NativeClientManifest,
  NativeClientManifestSchema,
} from '@ismou-workspace/core-contracts';
import apps from './modules/marketplace/built-in-apps.json' with { type: 'json' };
import { BUILT_IN_NATIVE_CLIENTS } from './modules/native-clients/built-in-native-clients';

/** What every core offers without an administrator: Ismou's own apps. */
export interface BuiltIns {
  /**
   * Ismou's own apps, declared by the core itself: their id, and the repository their releases
   * are read from. The core lists these repositories, and updates these apps with itself.
   */
  apps: readonly BuiltInApp[];
  /** Ismou's apps installed on devices (the Android apps), declared by the core itself. */
  nativeClients: readonly NativeClientManifest[];
}

export const BUILT_INS: BuiltIns = {
  apps: BuiltInAppSchema.array().parse(apps),
  nativeClients: NativeClientManifestSchema.array().parse(BUILT_IN_NATIVE_CLIENTS),
};
