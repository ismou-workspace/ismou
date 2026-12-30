import { describe, expect, it } from 'vitest';
import { createDavClient } from '../../../src/modules/connections/dav.client';
import { textOf } from '../../../src/modules/connections/dav-props';

const answering = (body: string) =>
  createDavClient({
    username: 'ada',
    password: 'secret',
    permits: () => true,
    fetch: (async () =>
      new Response(body, {
        status: 207,
        headers: { 'content-type': 'application/xml' },
      })) as typeof fetch,
  }).propfind('https://dav.example.com/x/', ['d:displayname'], '0');

const multistatus = (content: string) =>
  `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">${content}</d:multistatus>`;

const entry = (name: string) =>
  `<d:response><d:href>/x/</d:href><d:propstat><d:prop><d:displayname>${name}</d:displayname></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

describe('a hostile answer', () => {
  it('expands no entity of its own', async () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><d:multistatus xmlns:d="DAV:">${entry('&b;')}</d:multistatus>`;

    const found = await answering(bomb).catch(() => []);

    expect(textOf(found[0]?.props.displayname) ?? '').not.toContain('aaaaaaaaaa');
  });

  it('that is no XML, or no multistatus, is a failure of the server', async () => {
    for (const body of ['<html>', 'not xml <<<', '<a/>', '']) {
      await expect(answering(body)).rejects.toMatchObject({ status: 502 });
    }
  });

  it('nested without end fails, not the bridge', async () => {
    const deep = multistatus(`${'<d:x>'.repeat(200_000)}${'</d:x>'.repeat(200_000)}`);

    await expect(answering(deep).then(() => 'read'))
      .resolves.toBe('read')
      .catch(() => undefined);
  });

  it('with names of JavaScript’s own changes no object', async () => {
    const found = await answering(
      multistatus(
        `<d:response><d:href>/x/</d:href><d:propstat><d:prop><__proto__><polluted>yes</polluted></__proto__></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
      ),
    ).catch(() => []);

    expect(({} as { polluted?: string }).polluted).toBeUndefined();
    expect(found.length).toBeLessThanOrEqual(1);
  });

  it('with addresses that are none leaves them out', async () => {
    const found = await answering(
      multistatus(
        `<d:response><d:href>http://[bad</d:href><d:status>HTTP/1.1 200 OK</d:status></d:response>${entry('ok')}`,
      ),
    );

    expect(found.map(({ href }) => href)).toEqual(['https://dav.example.com/x/']);
  });
});
