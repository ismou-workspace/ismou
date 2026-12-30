import { describe, expect, it } from 'vitest';
import { createDavRefRepository } from '../../../src/modules/refs/dav-ref.repository';
import { createDavTestApp } from '../../support/dav-test-app';

async function setup() {
  const test = createDavTestApp();
  const { id } = await test.connect();
  const refs = createDavRefRepository(test.database);
  const file = (href: string) => ({ kind: 'file' as const, href });
  return { test, refs, id, file };
}

describe('refs', () => {
  it('keep an id for an address, and follow it when it moves', async () => {
    const { refs, id, file } = await setup();
    const [folder, inner, other] = refs.ensure(id, [
      file('/a/'),
      file('/a/b.txt'),
      file('/a_/c.txt'),
    ]);

    expect(refs.ensure(id, [file('/a/b.txt')])[0]?.id).toBe(inner?.id);
    refs.move(id, '/a/', '/z/');

    expect(refs.find(folder?.id ?? '')?.href).toBe('/z/');
    expect(refs.find(inner?.id ?? '')?.href).toBe('/z/b.txt');
    expect(refs.find(other?.id ?? '')?.href).toBe('/a_/c.txt');
  });

  it('forget a folder with all below it, and nothing else', async () => {
    const { refs, id, file } = await setup();
    const [, inner, other] = refs.ensure(id, [file('/a%/'), file('/a%/b'), file('/abc/d')]);

    refs.remove(id, '/a%/');

    expect(refs.find(inner?.id ?? '')).toBeUndefined();
    expect(refs.find(other?.id ?? '')).toBeDefined();
  });

  it('go with their connection', async () => {
    const { test, refs, id, file } = await setup();
    const [ref] = refs.ensure(id, [file('/a')]);

    test.app.connectionService.remove('0a7d3c52-6f1e-4b8a-9c2d-1e4f5a6b7c8d', id);

    expect(refs.find(ref?.id ?? '')).toBeUndefined();
  });
});
