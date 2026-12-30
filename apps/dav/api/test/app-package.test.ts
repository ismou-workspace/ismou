import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppPackageSourceSchema, PACKED_FIELDS } from '@ismou-workspace/contracts';
import { describe, expect, it } from 'vitest';
import { davManifest } from '../src/dav.manifest';
import { DAV_ICON } from '../src/modules/icons/server-icons';

/** The app's folder: its package file (each release names its runtime and bundle there). */
const APP_FOLDER = resolve(import.meta.dirname, '../..');

describe('the package file', () => {
  // What is written by hand: each release adds its format, platform, runtime and bundle.
  const written = JSON.parse(readFileSync(resolve(APP_FOLDER, 'ismou-app.json'), 'utf8'));
  for (const field of PACKED_FIELDS) delete written[field];
  const source = AppPackageSourceSchema.parse(written);

  it('describes this app, and ships its icon', () => {
    expect(source.id).toBe(davManifest.id);
    expect(readFileSync(resolve(APP_FOLDER, source.icon ?? ''), 'utf8')).toContain('<svg');
  });

  // The marketplace shows the repository's icon, the app switcher the one the app serves.
  it('ships the icon the app serves', () => {
    expect(readFileSync(resolve(APP_FOLDER, source.icon ?? ''), 'utf8')).toBe(DAV_ICON);
  });
});
