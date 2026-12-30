import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  ARTEMIS_BODY_DATA_URL,
  ARTEMIS_EYES,
  ARTEMIS_GAZES,
  ARTEMIS_OUTLINE,
  ARTEMIS_VIEW_BOX,
  artemisSvg,
  blinkAt,
  pointerGaze,
  thinkingGaze,
  typingGaze,
} from '../src/mascot.ts';

const asset = (name: string) => readFile(new URL(`../assets/${name}`, import.meta.url));

describe('her picture', () => {
  it('is 900 px, the PNG showing the very pixels of the webp', async () => {
    const [webp, png] = await Promise.all(
      ['artemis.webp', 'artemis.png'].map(async (name) =>
        sharp(await asset(name))
          .raw()
          .toBuffer({ resolveWithObject: true }),
      ),
    );
    expect([webp?.info.width, webp?.info.height]).toEqual([900, 900]);
    expect(png?.data.equals(webp?.data ?? Buffer.alloc(0))).toBe(true);
  });

  it('has a small twin of 128 px, light enough to inline', async () => {
    const data = Buffer.from(ARTEMIS_BODY_DATA_URL.split(',')[1] ?? '', 'base64');
    const meta = await sharp(data).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['webp', 128, 128]);
    expect(data.length).toBeLessThan(3000);
  });

  it('has an outline that fits the view box', () => {
    const [left = 0, top = 0, width = 0, height = 0] = ARTEMIS_VIEW_BOX.split(' ').map(Number);
    const values = (ARTEMIS_OUTLINE.path.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    const set = (value: number) => value * 0.26 - 1;
    const xs = values.filter((_, index) => index % 2 === 0).map(set);
    const ys = values.filter((_, index) => index % 2 === 1).map(set);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(left);
    expect(Math.max(...xs)).toBeLessThanOrEqual(left + width);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(top);
    expect(Math.max(...ys)).toBeLessThanOrEqual(top + height);
  });
});

describe('her eyes', () => {
  const box = { left: 100, top: 100, width: 100, height: 100 };

  it('follow the pointer, two units at most, from 260 px on', () => {
    expect(pointerGaze(box, { x: 148, y: 138 })).toEqual({ x: 0, y: 0, open: 1 });
    expect(pointerGaze(box, { x: 148 + 130, y: 138 })).toEqual({ x: 1, y: 0, open: 1 });
    expect(pointerGaze(box, { x: 148, y: 138 - 2000 })).toEqual({ x: 0, y: -2, open: 1 });
  });

  it('run along what is typed, to its end at 34 characters', () => {
    expect(typingGaze(0)).toEqual(ARTEMIS_GAZES.listens);
    expect(typingGaze(17).x).toBeCloseTo(-1.1);
    expect(typingGaze(400)).toEqual({ x: 0, y: 2, open: 1 });
  });

  it('blink once every 5.6 s', () => {
    expect(blinkAt(0)).toBe(1);
    expect(blinkAt(5600 * 0.95)).toBe(1);
    expect(blinkAt(5600 * 0.975)).toBeCloseTo(0.08);
    expect(blinkAt(5600 * 1.975)).toBeCloseTo(0.08);
    expect(blinkAt(5600)).toBe(1);
  });

  it('go from side to side while she works', () => {
    expect(thinkingGaze(0)).toEqual(ARTEMIS_GAZES.thinks);
    expect(thinkingGaze(900).x).toBeCloseTo(-1.4);
    expect(thinkingGaze(1800).x).toBeCloseTo(1.4);
  });
});

describe('artemisSvg', () => {
  it('draws the picture and the two eyes', () => {
    const svg = artemisSvg({ size: 40 });
    expect(svg).toContain(`viewBox="${ARTEMIS_VIEW_BOX}" width="40" height="40"`);
    expect(svg).toContain(ARTEMIS_BODY_DATA_URL);
    expect(svg).toContain('translate(0 0)');
    expect(svg.match(/<rect /g)).toHaveLength(ARTEMIS_EYES.rects.length);
  });

  it('closes her eyes where they are when she sleeps', () => {
    const svg = artemisSvg({ state: 'asleep' });
    expect(svg).toContain('translate(0 1.2)');
    expect(svg).toContain('y="8.992" width="1.95" height="0.816" rx="0.975" ry="0.156"');
  });

  it('takes another address for the picture', () => {
    expect(artemisSvg({ body: 'a.png?x=1&y="2"' })).toContain(
      'href="a.png?x=1&amp;y=&quot;2&quot;"',
    );
  });
});
