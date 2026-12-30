import { createHash } from 'node:crypto';
import {
  CONTACT_RELATION_TYPES,
  type Contact,
  type ContactFields,
  contactFieldsOf,
  contactFullName,
} from '@ismou-workspace/contacts-contracts';
import { readVcards, vcardOf } from '@ismou-workspace/contacts-contracts/files';
import type { Avatar } from '@ismou-workspace/contracts';

/*
 * One vCard is one contact. Reading and writing its fields is the type package's; what a server's
 * card holds besides (groups, photos, what other programs wrote) is kept line by line.
 */

/** A card longer than this is left out: photos make them large, nothing else should. */
export const MAX_CARD_BYTES = 5 * 1024 * 1024;

/** What the fields are written in: these lines are replaced, all others kept. */
const WRITTEN = new Set([
  'BEGIN',
  'END',
  'VERSION',
  'FN',
  'N',
  'NICKNAME',
  'X-PHONETIC-FIRST-NAME',
  'X-PHONETIC-MIDDLE-NAME',
  'X-PHONETIC-LAST-NAME',
  'EMAIL',
  'TEL',
  'ADR',
  'ORG',
  'TITLE',
  'BDAY',
  'X-ABDATE',
  'URL',
  'X-ABRELATEDNAMES',
  'RELATED',
  'NOTE',
]);

const STARRED = 'Starred';

/** One logical line of a card, folds and all, as it was. */
interface CardLine {
  group: string | undefined;
  /** Upper case. */
  name: string;
  text: string;
  value: string;
}

/** The card's logical lines; a quoted-printable value goes on after a line ending with `=`. */
export function cardLines(card: string): CardLine[] {
  const logical: string[] = [];
  let soft = false;
  for (const line of card.split(/\r\n|\r|\n/)) {
    if (line === '') continue;
    if (logical.length > 0 && (soft || /^[ \t]/.test(line))) {
      logical[logical.length - 1] += `\r\n${line}`;
    } else {
      logical.push(line);
    }
    soft = /^[^:]*QUOTED-PRINTABLE[^:]*:/i.test(logical.at(-1) ?? '') && line.endsWith('=');
  }
  return logical.map((text) => {
    const unfolded = text.replace(/\r\n[ \t]/g, '');
    const [, head = '', value = ''] = /^((?:[^:"]|"[^"]*")*):([\s\S]*)$/.exec(unfolded) ?? [];
    const [named = ''] = head.split(';');
    const dot = named.indexOf('.');
    return {
      group: dot < 0 ? undefined : named.slice(0, dot).toLowerCase(),
      name: named.slice(dot + 1).toUpperCase(),
      text,
      value,
    };
  });
}

const unescapeValue = (value: string) =>
  value.replace(/\\([\\;,nN])/g, (_, char) => (char === 'n' || char === 'N' ? '\n' : char));

const categoriesOf = (lines: readonly CardLine[]) =>
  lines
    .filter((line) => line.name === 'CATEGORIES')
    .flatMap((line) => line.value.split(/(?<!\\),/))
    .map((category) => unescapeValue(category).trim())
    .filter(Boolean);

/** vCard 4.0's `RELATED;TYPE=spouse:Name`, which the reader of files leaves out. */
function relatedOf(lines: readonly CardLine[]): ContactFields['relations'] {
  return lines
    .filter((line) => line.name === 'RELATED')
    .flatMap((line) => {
      const name = unescapeValue(line.value).trim();
      // An address or a `urn:uuid:` names a card, not a person in words.
      if (!name || /^[a-z][a-z0-9+.-]*:/i.test(name)) return [];
      const said = /TYPE="?([a-z-]+)/i.exec(line.text)?.[1]?.toLowerCase();
      const type = CONTACT_RELATION_TYPES.find((known) => known.toLowerCase() === said);
      return [
        type ? { name, type, label: null } : { name, type: 'custom' as const, label: said ?? null },
      ];
    });
}

export interface Card {
  fields: ContactFields;
  starred: boolean;
  uid: string | undefined;
  /** A group of iCloud's or of vCard 4.0: not a contact. */
  isGroup: boolean;
}

/** A card as a contact; `undefined` when it can't be read or names nobody. */
export function readCard(card: string): Card | undefined {
  if (card.length > MAX_CARD_BYTES) return undefined;
  const lines = cardLines(card);
  const value = (name: string) => lines.find((line) => line.name === name)?.value.trim();
  const isGroup = (value('X-ADDRESSBOOKSERVER-KIND') ?? value('KIND'))?.toLowerCase() === 'group';
  const [read] = readVcards(card).contacts;
  if (!read) return undefined;
  const fields = contactFieldsOf(read.input);
  const related = relatedOf(lines);
  return {
    fields: { ...fields, relations: [...fields.relations, ...related].slice(0, 20) },
    starred: categoriesOf(lines).includes(STARRED),
    uid: value('UID'),
    isGroup,
  };
}

/** The seed of the face drawn for a card: its photo stays in it, never shown. */
function avatarOf(href: string): Avatar {
  const hex = createHash('sha256').update(href).digest('hex');
  const seed = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  return { kind: 'generated', seed };
}

export function contactOf(
  { fields, starred }: Card,
  { href, ownerId, readerId }: { href: string; ownerId: string; readerId: string },
): Contact {
  return {
    ...fields,
    fullName: contactFullName(fields),
    // The star is the card's, so its owner's alone.
    favorite: readerId === ownerId && starred,
    avatar: avatarOf(href),
    createdBy: { accountId: ownerId, appId: 'dav' },
  };
}

const escapeValue = (value: string) => value.replace(/[\\;,]/g, '\\$&').replace(/\r?\n/g, '\\n');

/** Folds a line at 75 bytes, never inside a character. */
function folded(line: string): string {
  const parts: string[] = [''];
  let length = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (length + bytes > 75) {
      parts.push(' ');
      length = 1;
    }
    parts[parts.length - 1] += char;
    length += bytes;
  }
  return parts.join('\r\n');
}

export interface CardToWrite {
  fields: ContactFields;
  starred: boolean;
  uid: string;
}

/**
 * The card holding these fields: the version `original` had (3.0 for a new one), its unknown
 * lines and groups as they were.
 */
export function writeCard({ fields, starred, uid }: CardToWrite, original?: string): string {
  const before = original === undefined ? [] : cardLines(original);
  const version = before.find((line) => line.name === 'VERSION')?.value.trim() ?? '3.0';
  // 2.1 wrote its values another way: what is written here is 3.0.
  const written = version === '2.1' ? '3.0' : version;

  // What this card keeps: unknown properties, with the labels of their groups.
  const unknown = before.filter(
    (line) =>
      !WRITTEN.has(line.name) && !['UID', 'CATEGORIES', 'X-ABLABEL', 'X-ABADR'].includes(line.name),
  );
  const keptGroups = new Set(unknown.flatMap((line) => line.group ?? []));
  const labels = before.filter(
    (line) =>
      ['X-ABLABEL', 'X-ABADR'].includes(line.name) && line.group && keptGroups.has(line.group),
  );

  // The fields, numbering their groups after those kept.
  const taken = Math.max(
    0,
    ...[...keptGroups].map((group) => Number(/\d+$/.exec(group)?.[0] ?? 0)),
  );
  const generated = cardLines(
    vcardOf([
      {
        id: 'x',
        contact: {
          ...fields,
          fullName: '',
          favorite: false,
          avatar: { kind: 'generated', seed: '' },
          createdBy: { accountId: '', appId: 'dav' },
        },
      },
    ]),
  )
    .filter((line) => !['BEGIN', 'END', 'VERSION', 'UID'].includes(line.name))
    .map((line) =>
      line.group
        ? line.text.replace(/^item(\d+)/i, (_, number) => `item${Number(number) + taken}`)
        : line.text,
    )
    // vCard 4.0 writes a birthday without a year as `--MMDD`, with no stand-in year.
    .map((text) =>
      written === '4.0'
        ? text.replace(/;X-APPLE-OMIT-YEAR=\d+:\d{4}-(\d{2})-(\d{2})/i, ':--$1$2')
        : text,
    );

  const categories = categoriesOf(before).filter((category) => category !== STARRED);
  if (starred) categories.push(STARRED);
  return [
    'BEGIN:VCARD',
    `VERSION:${written}`,
    folded(`UID:${escapeValue(uid)}`),
    ...generated,
    ...(categories.length > 0
      ? [folded(`CATEGORIES:${categories.map(escapeValue).join(',')}`)]
      : []),
    ...[...unknown, ...labels].map((line) => line.text),
    'END:VCARD',
    '',
  ].join('\r\n');
}
