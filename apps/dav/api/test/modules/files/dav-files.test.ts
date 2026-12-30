import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  APP_PROTOCOL_PATHS,
  fillPath,
  type ProviderEntity,
  type ProviderEntityList,
} from '@ismou-workspace/contracts';
import { DriveItemSchema } from '@ismou-workspace/drive-contracts';
import { createGuardedFetch } from '@ismou-workspace/server-kit';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createDavTestApp, GRACE, providedPath } from '../../support/dav-test-app';
import type { FakeKind } from '../../support/fake-dav';

const ITEM = 'drive.item';
const items = providedPath(ITEM);
const READ = 'drive.item:read';
const WRITE = 'drive.item:write';

const operation = (entityId: string, name: string) =>
  fillPath(APP_PROTOCOL_PATHS.providedOperation, { type: ITEM, entityId, operation: name });

const bytes = (text: string) => new TextEncoder().encode(text);

async function setup(kind: FakeKind = 'nextcloud') {
  const test = createDavTestApp({ server: { kind } });
  const connection = await test.connect();
  const files = test.server.files as string;
  test.server.put(`${files}Work/`);
  test.server.put(`${files}Work/Budget.pdf`, {
    body: bytes('pdf bytes'),
    contentType: 'application/pdf',
  });
  test.server.put(`${files}50% #1 été.txt`, {
    body: bytes('odd name'),
    contentType: 'text/plain',
  });
  const list = async (query = '', options: object = {}) =>
    (
      (await (
        await test.asCore(`${items}${query}`, { permission: READ, ...options })
      ).json()) as ProviderEntityList
    ).entities;
  const named = async (name: string, query = '') =>
    (await list(query)).find(
      (item) => (item.data as { name: string }).name === name,
    ) as ProviderEntity;
  const write = (path: string, body?: unknown, method = 'POST', headers = {}) =>
    test.asCore(path, {
      permission: WRITE,
      method,
      ...(body !== undefined && { body }),
      headers,
    });
  const at = (path: string) => test.server.resources.get(`${files}${path}`);
  const upload = (name: string, content: string, parent?: string) => {
    const form = new FormData();
    form.set('file', new File([content], name, { type: 'text/plain' }));
    return write(`${items}${parent ? `?parent=${parent}` : ''}`, form);
  };
  return { ...test, connection, files, list, named, write, at, upload };
}

const names = (found: ProviderEntity[]) =>
  found.map((item) => (item.data as { name: string }).name).sort();

describe.each(['nextcloud', 'plain'] as const)('files of a %s server', (kind) => {
  it('list folders and names of any characters', async () => {
    const test = await setup(kind);

    const top = await test.list();
    expect(names(top)).toEqual(['50% #1 été.txt', 'Work']);
    for (const item of top) {
      expect(DriveItemSchema.parse(item.data)).toBeDefined();
      expect(item.parentId).toBeNull();
    }
    const work = await test.named('Work');
    const inside = await test.list(`?folder=${work.id}`);
    expect(names(inside)).toEqual(['Budget.pdf']);
    expect(inside[0]?.parentId).toBe(work.id);
    const odd = await test.named('50% #1 été.txt');
    const content = await test.asCore(operation(odd.id, 'content'), { permission: READ });
    expect(await content.text()).toBe('odd name');
    const part = await test.asCore(operation(odd.id, 'content'), {
      permission: READ,
      headers: { range: 'bytes=0-2' },
    });
    expect(part.status).toBe(206);
    expect(await part.text()).toBe('odd');
  });

  it('upload, number a taken name, save a new version only over the one read', async () => {
    const test = await setup(kind);

    const first = await test.upload('Notes.txt', 'one');
    const second = await test.upload('Notes.txt', 'two');
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(names(await test.list())).toContain('Notes (2).txt');

    const { id } = (await first.json()) as ProviderEntity;
    const form = new FormData();
    form.set('file', new File(['changed'], 'Notes.txt'));
    const saved = await test.write(operation(id, 'replace-content'), form, 'PUT');
    expect(await saved.json()).toEqual({ version: null });
    const puts = test.server.requests.filter(({ method }) => method === 'PUT');
    for (const put of puts) {
      expect(put.headers['if-match'] ?? put.headers['if-none-match']).toBeDefined();
    }
  });

  it('rename, move and copy, keeping ids, never over another', async () => {
    const test = await setup(kind);
    const budget = await test.named('Budget.pdf', `?folder=${(await test.named('Work')).id}`);

    const renamed = await test.write(providedPath(ITEM, budget.id), { name: 'Spend.pdf' }, 'PATCH');
    expect(renamed.status).toBe(200);
    expect((await renamed.json()) as ProviderEntity).toMatchObject({ id: budget.id });
    const clash = await test.write(providedPath(ITEM, budget.id), { name: 'spend.PDF' }, 'PATCH');
    expect(clash.status).toBe(200);
    const top = await test.write(providedPath(ITEM, budget.id), { root: true }, 'PATCH');
    expect(((await top.json()) as ProviderEntity).parentId).toBeNull();

    const work = await test.named('Work');
    const copy = await test.write(operation(work.id, 'copy'), { parentId: null });
    expect(copy.status).toBe(201);
    const into = await test.write(operation(work.id, 'copy'), { parentId: work.id });
    expect(into.status).toBe(400);
  });

  it('trash, put back and delete for good', async () => {
    const test = await setup(kind);
    const work = await test.named('Work');
    const budget = await test.named('Budget.pdf', `?folder=${work.id}`);

    expect((await test.write(operation(budget.id, 'trash'))).status).toBe(204);
    expect(await test.list(`?folder=${work.id}`)).toEqual([]);
    const [trashed] = await test.list('?trashed=true');
    expect(trashed).toMatchObject({ id: budget.id });
    expect(trashed?.data).toMatchObject({ name: 'Budget.pdf', inTrash: true });
    expect(names(await test.list())).not.toContain('.ismou-trash');

    expect((await test.write(operation(budget.id, 'restore'))).status).toBe(204);
    expect(names(await test.list(`?folder=${work.id}`))).toEqual(['Budget.pdf']);
    expect((await test.named('Budget.pdf', `?folder=${work.id}`)).id).toBe(budget.id);

    await test.write(operation(budget.id, 'trash'));
    const deleted = await test.write(providedPath(ITEM, budget.id), undefined, 'DELETE');
    expect(deleted.status).toBe(204);
    expect(await test.list('?trashed=true')).toEqual([]);
  });

  it('say an item gone only once its folder answers', async () => {
    const test = await setup(kind);
    const work = await test.named('Work');
    const budget = await test.named('Budget.pdf', `?folder=${work.id}`);
    test.server.remove(`${test.files}Work/Budget.pdf`);

    const gone = await test.asCore(providedPath(ITEM, budget.id), { permission: READ });

    expect(gone.status).toBe(410);
  });
});

describe('files of a server', () => {
  it('search and list recent files on Nextcloud alone', async () => {
    const test = await setup();
    const plain = await setup('plain');

    expect(names(await test.list('?files=true'))).toEqual(['50% #1 été.txt', 'Budget.pdf']);
    expect(test.server.log().some((line) => line.startsWith('SEARCH '))).toBe(true);
    expect(await plain.list('?files=true')).toEqual([]);
  });

  it('keep their shares within the shared folder', async () => {
    const test = await setup();
    const work = await test.named('Work');
    const odd = await test.named('50% #1 été.txt');
    const share = { actorId: GRACE, within: { type: ITEM, id: work.id } };

    expect(names(await test.list('', share))).toEqual(['Work']);
    const outside = await test.asCore(providedPath(ITEM, odd.id), { permission: READ, ...share });
    expect(outside.status).toBe(404);
    const toTop = await test.asCore(providedPath(ITEM, work.id), {
      permission: WRITE,
      method: 'PATCH',
      body: { root: true },
      ...share,
    });
    expect(toTop.status).toBe(404);
  });

  it('delete after thirty days what the bridge trashed, and nothing sooner', async () => {
    const test = await setup('plain');
    const odd = await test.named('50% #1 été.txt');
    await test.write(operation(odd.id, 'trash'));

    await test.app.trashExpiry.run(new Date(Date.now() + 29 * 86_400_000));
    expect(await test.list('?trashed=true')).toHaveLength(1);
    await test.app.trashExpiry.run(new Date(Date.now() + 31 * 86_400_000));
    expect(await test.list('?trashed=true')).toEqual([]);
    expect(test.database.all(sql`SELECT * FROM dav_trash`)).toEqual([]);
  });

  it('stream fifty megabytes through the guarded fetch', async () => {
    let received = 0;
    const server = createServer((request, response) => {
      request.on('data', (chunk: Buffer) => {
        received += chunk.length;
      });
      request.on('end', () => response.writeHead(201).end(Buffer.alloc(50 * 1024 * 1024)));
    });
    await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
    const fetch = createGuardedFetch({
      allowedHosts: () => new Set(['127.0.0.1']),
      maxResponseBytes: Number.POSITIVE_INFINITY,
      timeoutMs: 60_000,
    });

    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/f`, {
      method: 'PUT',
      body: new Blob([new Uint8Array(50 * 1024 * 1024)]),
    });
    let size = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      size += chunk.length;
    }
    server.close();

    expect([received, size]).toEqual([50 * 1024 * 1024, 50 * 1024 * 1024]);
  }, 30_000);
});
