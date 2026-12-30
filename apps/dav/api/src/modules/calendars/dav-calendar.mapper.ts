import { CALENDAR_COLORS, type CalendarColor } from '@ismou-workspace/calendar-contracts';

/* A server's calendar colour, as one of the six tints and back. */

const HEX: Record<CalendarColor, string> = {
  blue: '#4986E7',
  coral: '#F83A22',
  mint: '#16A765',
  butter: '#FAD165',
  peach: '#FF7537',
  lilac: '#A47AE2',
};

/** Below this saturation, a colour is a grey: it has no hue to match. */
const GREY_SATURATION = 0.15;

function hueOf(hex: string): { hue: number; saturation: number } {
  const value = Number.parseInt(hex.slice(1, 7), 16);
  const [red, green, blue] = [value >> 16, value >> 8, value].map(
    (channel) => (channel & 0xff) / 255,
  ) as [number, number, number];
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const chroma = max - min;
  const lightness = (max + min) / 2;
  const saturation = chroma === 0 ? 0 : chroma / (1 - Math.abs(2 * lightness - 1));
  let hue = 0;
  if (chroma > 0) {
    if (max === red) hue = ((green - blue) / chroma) % 6;
    else if (max === green) hue = (blue - red) / chroma + 2;
    else hue = (red - green) / chroma + 4;
  }
  return { hue: (hue * 60 + 360) % 360, saturation };
}

/** The tint nearest in hue to `#RRGGBB` (or `#RRGGBBAA`); blue for a grey or none. */
export function tintOf(color: string | undefined): CalendarColor {
  if (!color || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) return 'blue';
  const { hue, saturation } = hueOf(color);
  if (saturation < GREY_SATURATION) return 'blue';
  const distance = (tint: CalendarColor) => {
    const gap = Math.abs(hueOf(HEX[tint]).hue - hue);
    return Math.min(gap, 360 - gap);
  };
  return CALENDAR_COLORS.reduce((nearest, tint) =>
    distance(tint) < distance(nearest) ? tint : nearest,
  );
}

export const hexOf = (tint: CalendarColor) => HEX[tint];
