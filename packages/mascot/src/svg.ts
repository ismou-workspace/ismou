import { ARTEMIS_BODY_DATA_URL } from './body.ts';
import { ARTEMIS_EYES, ARTEMIS_VIEW_BOX } from './eyes.ts';
import { ARTEMIS_GAZES, type ArtemisState } from './gaze.ts';

const round = (value: number) => Number(value.toFixed(3));

/**
 * Her as one still SVG: the picture, and her eyes as they are in a state. `body` is another address
 * for the picture, for a renderer that reads no webp.
 */
export function artemisSvg({
  state = 'waits',
  size = 72,
  body = ARTEMIS_BODY_DATA_URL,
}: {
  state?: ArtemisState;
  size?: number;
  body?: string;
} = {}): string {
  const { x, y, open } = ARTEMIS_GAZES[state];
  const [left, top, width, height] = ARTEMIS_VIEW_BOX.split(' ');
  const eyes = ARTEMIS_EYES.rects
    .map((eye) => {
      // Closing, an eye shrinks towards its middle, its round ends flattening with it.
      const shown = eye.height * open;
      const at = eye.y + (eye.height - shown) / 2;
      return `<rect x="${eye.x}" y="${round(at)}" width="${eye.width}" height="${round(shown)}" rx="${eye.rx}" ry="${round(eye.rx * open)}"/>`;
    })
    .join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ARTEMIS_VIEW_BOX}" width="${size}" height="${size}" overflow="visible" font-size="${size}">` +
    `<image href="${body.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}" x="${left}" y="${top}" width="${width}" height="${height}"/>` +
    `<g fill="${ARTEMIS_EYES.colour}" style="filter:${ARTEMIS_EYES.shadow}" transform="translate(${x} ${y})">${eyes}</g>` +
    '</svg>'
  );
}
