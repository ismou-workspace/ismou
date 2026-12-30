import { platformTables } from '@ismou-workspace/app-server';

/* Every table of the bridge. Import as a namespace: `import * as schema`. */

export const { appKeys, appSessions, appSignInAttempts } = platformTables;
export { davAllowedHosts } from '../modules/connections/dav-allowed-host.entity';
export { davConnections } from '../modules/connections/dav-connection.entity';
export { davTrash } from '../modules/files/dav-trash.entity';
export { davRefs } from '../modules/refs/dav-ref.entity';
