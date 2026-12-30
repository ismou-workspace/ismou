/*
 * An event's id is its ref's; an occurrence written alone in its series adds its start in
 * seconds: `<ref>~<start>`.
 */

export const occurrenceId = (refId: string, start: string) =>
  `${refId}~${Math.floor(Date.parse(start) / 1000)}`;

export function parseEventId(entityId: string): { refId: string; start: number | undefined } {
  const [refId = '', seconds] = entityId.split('~');
  return {
    refId,
    start: seconds && /^\d{1,12}$/.test(seconds) ? Number(seconds) * 1000 : undefined,
  };
}
