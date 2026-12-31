import {
  type NativeClientManifest,
  NativeClientManifestSchema,
} from '@ismou-workspace/core-contracts';
import repositories from './modules/marketplace/built-in-repositories.json' with { type: 'json' };
import { BUILT_IN_NATIVE_CLIENTS } from './modules/native-clients/built-in-native-clients';

/** What every core offers without an administrator: Ismou's own apps. */
export interface BuiltIns {
  /** The marketplace's repositories of Ismou's apps. */
  repositories: readonly string[];
  /** Ismou's apps installed on devices (the Android apps), declared by the core itself. */
  nativeClients: readonly NativeClientManifest[];
}

export const BUILT_INS: BuiltIns = {
  repositories,
  nativeClients: NativeClientManifestSchema.array().parse(BUILT_IN_NATIVE_CLIENTS),
};
