import {
  createLogger,
  createSecretBox,
  loadSecretKey,
  startHttpServer,
} from '@ismou-workspace/server-kit';
import { openDavDatabase } from './database/dav-database';
import { createDavApp } from './dav.app';
import { loadDavConfig } from './dav.config';

const logger = createLogger({ name: 'dav-api' });
const config = loadDavConfig();
const { database, close } = openDavDatabase(config);
const secrets = createSecretBox(
  loadSecretKey({ databasePath: config.databasePath, key: config.secretKey }),
);
const app = createDavApp({ database, config, secrets, logger });
app.watch.start();
app.trashExpiry.start();
startHttpServer({ app, port: config.port, name: 'dav-api', logger, onShutdown: close });
