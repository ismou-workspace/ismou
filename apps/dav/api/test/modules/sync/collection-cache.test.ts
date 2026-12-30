import { describe, expect, it } from 'vitest';
import { createCollectionCache } from '../../../src/modules/sync/collection-cache';
import { createCollectionWatch } from '../../../src/modules/sync/collection-watch.job';
import { createDavTestApp } from '../../support/dav-test-app';
import type { FakeDavOptions } from '../../support/fake-dav';

const BOOK = 'contacts/';

async function setup({ cards = 3, ...options }: FakeDavOptions & { cards?: number } = {}) {
  const test = createDavTestApp({ server: options });
  const connection = await test.connect();
  const path = `${test.server.addressBooks}${BOOK}`;
  test.server.put(path, { type: 'addressbook' });
  const card = (name: string, extra = '') =>
    test.server.put(`${path}${name}.vcf`, {
      body: new TextEncoder().encode(`BEGIN:VCARD\nFN:${name}${extra}\nEND:VCARD\n`),
    });
  for (let number = 0; number < cards; number += 1) card(`card${number}`);
  const cache = createCollectionCache();
  const request = () => ({
    key: `${connection.id} book`,
    client: test.app.connectionService.client(connection),
    url: `${test.server.origin}${path}`,
    kind: 'address-book' as const,
    parse: (data: string) => /FN:(.*)/.exec(data)?.[1],
  });
  const read = async () => {
    const before = test.server.requests.length;
    const content = await cache.get(request());
    return {
      names: [...content.objects.values()].map(({ value }) => value).sort(),
      changed: content.changed.map((href) => href.split('/').pop()).sort(),
      asked: test.server.requests.slice(before).map(({ method }) => method),
    };
  };
  return { test, cache, card, path, read, request };
}

describe.each([
  ['with sync-collection', true],
  ['without', false],
])('the collection cache %s', (_label, sync) => {
  it('asks only the token while nothing changes', async () => {
    const { read } = await setup({ sync });

    expect((await read()).names).toEqual(['card0', 'card1', 'card2']);
    const again = await read();
    expect(again.asked).toEqual(['PROPFIND']);
    expect(again.names).toHaveLength(3);
    expect(again.changed).toEqual([]);
  });

  it('asks only for what changed, added or went', async () => {
    const { read, card, path, test } = await setup({ sync });
    await read();

    card('card1', ' changed');
    card('card3');
    test.server.remove(`${path}card0.vcf`);
    const { names, changed, asked } = await read();

    expect(names).toEqual(['card1 changed', 'card2', 'card3']);
    expect(changed).toEqual(['card0.vcf', 'card1.vcf', 'card3.vcf']);
    const multiget = test.server.requests.filter(({ body }) => body.includes('multiget')).at(-1);
    expect(multiget?.body).not.toContain('card2.vcf');
    expect(asked).toContain('REPORT');
  });

  it('reads 2,000 contacts once, then makes one request', async () => {
    const { read } = await setup({ sync, cards: 2000 });

    expect((await read()).names).toHaveLength(2000);
    expect((await read()).asked).toEqual(['PROPFIND']);
  });
});

describe('the collection cache', () => {
  it('reads everything again when the server no longer takes its token', async () => {
    const { read, test, path } = await setup();
    await read();
    test.server.forgetHistory(path);
    test.server.remove(`${path}card2.vcf`);

    expect((await read()).names).toEqual(['card0', 'card1']);
  });

  it('shares one reading between two callers', async () => {
    const { cache, request, test } = await setup();
    const before = test.server.requests.length;

    await Promise.all([cache.get(request()), cache.get(request())]);

    const made = test.server.requests.slice(before);
    expect(made.filter(({ method }) => method === 'PROPFIND')).toHaveLength(1);
  });

  it('lets go of the least used past its limit', async () => {
    const { test, request } = await setup();
    const small = createCollectionCache({ maxBytes: 10 });
    await small.get(request());
    await small.get({ ...request(), key: 'other' });
    const before = test.server.requests.length;

    await small.get(request());

    expect(test.server.requests.length).toBeGreaterThan(before + 1);
  });

  it('reports what changed elsewhere in a collection looked at', async () => {
    const { cache, request, card } = await setup();
    const reported: string[][] = [];
    const watch = createCollectionWatch({ cache });
    await cache.get(request());
    watch.note('book', { request, report: (changed) => void reported.push([...changed]) });

    await watch.run();
    card('card9');
    await watch.run();

    expect(reported).toHaveLength(1);
    expect(reported[0]?.[0]).toContain('card9.vcf');
  });
});
