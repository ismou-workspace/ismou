/* Reading the properties of a `207`, which the server is free to shape as it likes. */

export function textOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') {
    const { _text, _cdata } = value as { _text?: unknown; _cdata?: unknown };
    return textOf(_text ?? _cdata);
  }
  return undefined;
}

export function numberOf(value: unknown): number | undefined {
  const text = textOf(value);
  const number = text === undefined || text.trim() === '' ? Number.NaN : Number(text);
  return Number.isFinite(number) ? number : undefined;
}

/** The `<href>` of a property, resolved against where it was read. */
export function hrefOf(value: unknown, base: string): string | undefined {
  const found = (value as { href?: unknown } | undefined)?.href;
  const href = textOf(Array.isArray(found) ? found[0] : found);
  if (!href) return undefined;
  try {
    return new URL(href, base).href;
  } catch {
    return undefined;
  }
}

/** The names of the elements inside a property (`resourcetype`, `supported-report-set`). */
export const childNames = (value: unknown): string[] =>
  value && typeof value === 'object' ? Object.keys(value as object) : [];

export const listOf = <Item = unknown>(value: unknown): Item[] =>
  value === undefined || value === null ? [] : ((Array.isArray(value) ? value : [value]) as Item[]);
