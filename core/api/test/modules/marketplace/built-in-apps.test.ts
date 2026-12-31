import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  APP_BUNDLE_SERVER,
  type AppPackageInput,
  fillPath,
  PLATFORM_VERSION,
  type SettingsPage,
} from '@ismou-workspace/contracts';
import {
  type AppRepositoryList,
  type BuiltInApp,
  type Installation,
  type InstallationList,
  MARKETPLACE_API_PATHS,
  repositoryFilesUrl,
} from '@ismou-workspace/core-contracts';
import { createTestBrowser, type TestBrowser } from '@ismou-workspace/test-kit';
import { c as createTar } from 'tar';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type CoreDatabase, openCoreDatabase } from '../../../src/database/core-database';
import type {
  AppProcessSpec,
  AppSupervisor,
} from '../../../src/modules/marketplace/app-process.supervisor';
import { createAppRepositoryRepository } from '../../../src/modules/marketplace/app-repository.repository';
import { createInstallationRepository } from '../../../src/modules/marketplace/installation.repository';
import { pageOf, uninstallApp } from '../../support/core-settings';
import {
  register,
  startTestCore,
  TEST_DATABASE_CONFIG,
  type TestCore,
} from '../../support/test-core';

/** The repository the core declares for Notes, and an earlier core's address of it. */
const DECLARED = 'https://github.com/ismou-workspace/ismou/tree/main/apps/notes';
const FORMER = 'https://github.com/ismou-workspace/notes';
const OTHER = 'https://github.com/acme/wiki';

const BUILT_IN: readonly BuiltInApp[] = [
  { id: 'notes', repository: DECLARED },
  { id: 'tasks', repository: 'https://github.com/ismou-workspace/ismou/tree/main/apps/tasks' },
];

/** A bundle as a repository publishes it: its server's module, and its hash. */
async function createBundle(version: string) {
  const folder = await mkdtemp(join(tmpdir(), 'ismou-bundle-'));
  await mkdir(join(folder, 'api/dist'), { recursive: true });
  await writeFile(join(folder, APP_BUNDLE_SERVER), `// Notes ${version}\n`);
  await mkdir(join(folder, 'web/dist'), { recursive: true });
  await writeFile(join(folder, 'web/dist/index.html'), '<!doctype html>');
  const archive = join(folder, 'bundle.tar.gz');
  await createTar({ gzip: true, file: archive, cwd: folder, portable: true }, ['api', 'web']);
  const bytes = await readFile(archive);
  await rm(folder, { recursive: true, force: true });
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

const notesPackage = (version: string, sha256: string): AppPackageInput => ({
  id: 'notes',
  name: 'Notes',
  version,
  icon: 'icon.svg',
  format: 1,
  platform: PLATFORM_VERSION,
  runtime: 1,
  bundle: { url: `notes-${version}.tar.gz`, sha256 },
});

/** What each repository publishes: its package, and the files of its bundle. */
const published = new Map<string, { package: AppPackageInput; files: Map<string, Uint8Array> }>();

async function publish(repository: string, version: string) {
  const bundle = await createBundle(version);
  const files = repositoryFilesUrl(repository);
  published.set(repository, {
    package: notesPackage(version, bundle.sha256),
    files: new Map([[`${files}notes-${version}.tar.gz`, bundle.bytes]]),
  });
}

const repositoryFetch: typeof globalThis.fetch = async (input) => {
  const { url } = new Request(input);
  for (const [repository, offer] of published) {
    const files = repositoryFilesUrl(repository);
    if (url === `${files}ismou-app.json`) return Response.json(offer.package);
    const file = offer.files.get(url);
    if (file) return new Response(file);
  }
  return new Response('Not found', { status: 404 });
};

/** Stands in for the real supervisor: what the core asked it to run. */
function createFakeSupervisor() {
  const started: AppProcessSpec[] = [];
  const running = new Set<string>();
  const supervisor: Pick<AppSupervisor, 'start' | 'stop' | 'status'> = {
    async start(spec) {
      started.push(spec);
      running.add(spec.appId);
    },
    async stop(appId) {
      running.delete(appId);
    },
    status(appId) {
      return running.has(appId) ? { state: 'running', error: null, port: 4100 } : undefined;
    },
  };
  return { supervisor, started };
}

let core: TestCore | undefined;
let admin: TestBrowser;
let fake: ReturnType<typeof createFakeSupervisor> | undefined;
let closeDatabase = () => {};
const folders: string[] = [];

afterEach(async () => {
  await core?.close();
  core = undefined;
  closeDatabase();
  closeDatabase = () => {};
  published.clear();
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true, maxRetries: 5 });
  }
});

interface StartOptions {
  /** The database of an earlier core (an upgrade); it stays open when this one closes. */
  database?: CoreDatabase;
  /** The version running, when not the test core's. */
  version?: string;
  /** Runs the servers of the apps it installs (a fake supervisor). */
  runsApps?: boolean;
  /** Reuses a browser: a core restarted on the same database keeps its sessions. */
  browser?: TestBrowser;
}

/** A core offering Ismou's own apps (`built-in-apps.json` of the test). */
async function startCore(apps: readonly BuiltInApp[], options: StartOptions = {}) {
  await core?.close();
  const { database, version, runsApps = false, browser } = options;
  fake = undefined;
  let appsFolder: string | undefined;
  if (runsApps) {
    fake = createFakeSupervisor();
    appsFolder = await mkdtemp(join(tmpdir(), 'ismou-apps-'));
    folders.push(appsFolder);
  }
  core = await startTestCore({
    database,
    config: {
      ...(version && { version }),
      ...(appsFolder && {
        apps: {
          folder: appsFolder,
          runtimeModules: resolve(import.meta.dirname, '../../../node_modules'),
          sandbox: true,
        },
      }),
    },
    builtIns: { apps, nativeClients: [] },
    supervisor: fake?.supervisor,
    repositoryFetch,
  });
  admin = browser ?? createTestBrowser();
  if (!browser) await register(core, admin, 'ada@example.com');
  return core;
}

async function listRepositories(started: TestCore) {
  const response = await admin.request(started.api(MARKETPLACE_API_PATHS.repositories));
  expect(response.status).toBe(200);
  return ((await response.json()) as AppRepositoryList).repositories;
}

async function listInstallations(started: TestCore) {
  const response = await admin.request(started.api(MARKETPLACE_API_PATHS.installations));
  expect(response.status).toBe(200);
  return ((await response.json()) as InstallationList).installations;
}

const removeRepository = (started: TestCore, repositoryId: string) =>
  admin.request(started.api(fillPath(MARKETPLACE_API_PATHS.repository, { repositoryId })), {
    method: 'DELETE',
  });

const install = (started: TestCore, repositoryId: string) =>
  admin.sendJson(started.api(MARKETPLACE_API_PATHS.installations), { repositoryId });

/** Waits for the marketplace to be done with the app (it installs in the background). */
const settled = (started: TestCore, expected: Partial<Installation>) =>
  vi.waitFor(
    async () => {
      const [notes] = await listInstallations(started);
      expect(notes).toMatchObject(expected);
      return notes as Installation;
    },
    { timeout: 15_000, interval: 50 },
  );

const actionIds = (page: SettingsPage) =>
  page.blocks.flatMap((block) =>
    block.block === 'section' ? (block.actions ?? []).map(({ id }) => id) : [],
  );

describe('built-in apps', () => {
  it('are listed by every core, and their repositories stay', async () => {
    const started = await startCore(BUILT_IN);

    const repositories = await listRepositories(started);
    expect(repositories.map(({ url, builtIn }) => ({ url, builtIn }))).toEqual(
      BUILT_IN.map(({ repository }) => ({ url: repository, builtIn: true })),
    );
    const [first] = repositories;
    if (!first) throw new Error('No repository.');
    expect((await removeRepository(started, first.id)).status).toBe(409);
    expect(await listRepositories(started)).toHaveLength(BUILT_IN.length);
  });

  it('keeps the ones an earlier core listed, by any address of the same files, first', async () => {
    const earlier = openCoreDatabase(TEST_DATABASE_CONFIG);
    closeDatabase = earlier.close;
    // An earlier core declared per-app repositories; one was listed under its .git address.
    const perApp: readonly BuiltInApp[] = [
      { id: 'notes', repository: FORMER },
      { id: 'tasks', repository: 'https://github.com/ismou-workspace/tasks' },
    ];
    const records = createAppRepositoryRepository(earlier.database);
    const notes = records.create({ url: `${FORMER}.git`, addedBy: null });
    const other = records.create({ url: OTHER, addedBy: null });

    const started = await startCore(perApp, { database: earlier.database });

    const repositories = await listRepositories(started);
    expect(repositories.map(({ id, url, builtIn }) => ({ id, url, builtIn }))).toEqual([
      // Ismou's own first, in their file's order; then the others.
      { id: notes.id, url: notes.url, builtIn: true },
      { id: expect.any(String), url: perApp[1]?.repository, builtIn: true },
      { id: other.id, url: other.url, builtIn: false },
    ]);
    expect((await removeRepository(started, notes.id)).status).toBe(409);
    expect((await removeRepository(started, other.id)).status).toBe(204);
  });

  it('moves an earlier address of one of its own apps to the declared repository, and drops it', async () => {
    const earlier = openCoreDatabase(TEST_DATABASE_CONFIG);
    closeDatabase = earlier.close;
    // An earlier core declared the former address, and Notes was installed from it.
    await publish(FORMER, '1.0.2');
    let started = await startCore([{ id: 'notes', repository: FORMER }], {
      database: earlier.database,
      runsApps: true,
    });
    const [former] = await listRepositories(started);
    if (!former) throw new Error('No repository.');
    expect((await install(started, former.id)).status).toBe(202);
    await settled(started, { appId: 'notes', version: '1.0.2', state: 'running' });

    // A newer core declares the repository of Notes moved: the transition is fluent.
    await publish(DECLARED, '1.0.4');
    started = await startCore([{ id: 'notes', repository: DECLARED }], {
      database: earlier.database,
      browser: admin,
    });

    const repositories = await listRepositories(started);
    expect(repositories.map(({ url, builtIn }) => ({ url, builtIn }))).toEqual([
      { url: DECLARED, builtIn: true },
    ]);
    const moved = createInstallationRepository(started.database).find('notes');
    expect(moved?.repositoryId).toBe(repositories[0]?.id);
    expect(moved?.package.version).toBe('1.0.2');
  });

  it('refuses a repository offering one of its own apps', async () => {
    await publish(OTHER, '1.0.0');
    const started = await startCore([{ id: 'notes', repository: DECLARED }]);

    const response = await admin.sendJson(started.api(MARKETPLACE_API_PATHS.repositories), {
      url: OTHER,
    });
    expect(response.status).toBe(409);
    expect(await listRepositories(started)).toHaveLength(1);
  });

  it('refuses to remove a repository an administrator added, offering one of its own apps', async () => {
    const earlier = openCoreDatabase(TEST_DATABASE_CONFIG);
    closeDatabase = earlier.close;
    // An earlier core declared nothing: the administrator added the repository themselves.
    await publish(OTHER, '1.0.0');
    let started = await startCore([], { database: earlier.database });
    const added = await admin.sendJson(started.api(MARKETPLACE_API_PATHS.repositories), {
      url: OTHER,
    });
    expect(added.status).toBe(201);

    started = await startCore([{ id: 'notes', repository: DECLARED }], {
      database: earlier.database,
      browser: admin,
    });
    const repositories = await listRepositories(started);
    const duplicate = repositories.find(({ url }) => url === OTHER);
    expect(duplicate?.builtIn).toBe(true);
    if (!duplicate) throw new Error('No duplicate repository.');
    expect((await removeRepository(started, duplicate.id)).status).toBe(409);
  });

  it('refuses to uninstall one of its own apps, and offers no removal', async () => {
    await publish(DECLARED, '1.0.0');
    const started = await startCore([{ id: 'notes', repository: DECLARED }], { runsApps: true });
    const [repository] = await listRepositories(started);
    if (!repository) throw new Error('No repository.');
    expect((await install(started, repository.id)).status).toBe(202);
    await settled(started, { appId: 'notes', state: 'running' });

    const page = await pageOf(started, admin, 'administration', 'app', 'notes');
    expect(actionIds(page)).toEqual(['restart', 'log']);
    expect((await uninstallApp(started, admin, 'notes')).status).toBe(409);
    expect(await listInstallations(started)).toHaveLength(1);
  });

  it('updates its own apps with the core, and only then', async () => {
    const earlier = openCoreDatabase(TEST_DATABASE_CONFIG);
    closeDatabase = earlier.close;
    await publish(DECLARED, '1.0.0');
    let started = await startCore([{ id: 'notes', repository: DECLARED }], {
      database: earlier.database,
      runsApps: true,
    });
    const [repository] = await listRepositories(started);
    if (!repository) throw new Error('No repository.');
    expect((await install(started, repository.id)).status).toBe(202);
    await settled(started, { appId: 'notes', version: '1.0.0', state: 'running' });

    // The repository offers a new release, but the core is unchanged: nothing updates.
    await publish(DECLARED, '1.1.0');
    started = await startCore([{ id: 'notes', repository: DECLARED }], {
      database: earlier.database,
      browser: admin,
      runsApps: true,
    });
    const [unchanged] = await listInstallations(started);
    expect(unchanged).toMatchObject({ version: '1.0.0', update: { version: '1.1.0' } });

    // A newer core starts: Notes takes the release its repository offers.
    started = await startCore([{ id: 'notes', repository: DECLARED }], {
      database: earlier.database,
      version: '0.12.0',
      browser: admin,
      runsApps: true,
    });
    await settled(started, { appId: 'notes', version: '1.1.0', state: 'running' });
  });
});
