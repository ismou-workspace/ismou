/**
 * Writes what is made from `assets/artemis.webp`, her one original picture: the lossless PNG beside
 * it, and `src/body.ts`, the same picture at 128 px as a data URL. `pnpm body`.
 */
import { readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';

const at = (path: string) => new URL(`../${path}`, import.meta.url);
const original = await readFile(at('assets/artemis.webp'));

await writeFile(at('assets/artemis.png'), await sharp(original).png().toBuffer());

const small = await sharp(original).resize(128, 128).webp({ quality: 80, effort: 6 }).toBuffer();
await writeFile(
  at('src/body.ts'),
  `// Written by scripts/write-body.ts from assets/artemis.webp: don't edit.

/** Her picture at 128 px, webp: for icons and small sizes. */
export const ARTEMIS_BODY_DATA_URL =
  'data:image/webp;base64,${small.toString('base64')}';
`,
);
