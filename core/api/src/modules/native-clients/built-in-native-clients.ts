import type { NativeClientManifest } from '@ismou-workspace/core-contracts';

/**
 * Ismou's own native clients, declared by the core itself: enrolled at start, enrolled again
 * when a newer core changes them, dropped when a newer core removes them.
 */
export const BUILT_IN_NATIVE_CLIENTS = [
  {
    kind: 'native',
    id: 'ismou-mobile',
    name: 'Ismou for Android',
    description:
      'Ismou on Android: signs your account in for Artemis, Contacts and Pass on this phone.',
    permissions: ['account:read', 'artemis:use', 'contacts.contact:read', 'contacts.contact:write'],
    apps: ['pass', 'contacts'],
    redirectUris: ['net.ismou.artemis:/oauth'],
  },
] satisfies readonly NativeClientManifest[];
