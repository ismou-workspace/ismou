/** What she is doing. Only her eyes tell. */
export type ArtemisState = 'waits' | 'listens' | 'thinks' | 'shows' | 'asleep';

/** Where her eyes are, in units of the view box, and how open: 1, or less when they close. */
export interface Gaze {
  x: number;
  y: number;
  open: number;
}

const gaze = (x: number, y: number, open = 1): Gaze => ({ x, y, open });

/** Her eyes in each state, before anything moves them. */
export const ARTEMIS_GAZES: Readonly<Record<ArtemisState, Gaze>> = {
  waits: gaze(0, 0),
  listens: gaze(-2.2, 2),
  thinks: gaze(1.4, -1.7),
  shows: gaze(-0.4, 2.2),
  asleep: gaze(0, 1.2, 0.16),
};

/** Waiting, she looks at the pointer: at most 2 units away, reached at 260 px. */
export function pointerGaze(
  box: { left: number; top: number; width: number; height: number },
  point: { x: number; y: number },
): Gaze {
  const dx = point.x - box.left - box.width * 0.48;
  const dy = point.y - box.top - box.height * 0.38;
  const distance = Math.hypot(dx, dy) || 1;
  const reach = (Math.min(1, distance / 260) * 2) / distance;
  return gaze(dx * reach, dy * reach);
}

/** Listening, her eyes run along the line being written, to its end at 34 characters. */
export function typingGaze(length: number): Gaze {
  return gaze(-2.2 + Math.min(1, length / 34) * 2.2, 2);
}

const BLINK_EVERY = 5600;
const SHUT = 0.08;

/** The height of her eyes at a time: 1, but for a short blink down to 0.08 every 5.6 s. */
export function blinkAt(milliseconds: number): number {
  const at = (((milliseconds % BLINK_EVERY) + BLINK_EVERY) % BLINK_EVERY) / BLINK_EVERY;
  // Closing from 95.5 %, shut at 97.5 %, open again at the end.
  if (at <= 0.955) return 1;
  const shut = at < 0.975 ? (at - 0.955) / 0.02 : (1 - at) / 0.025;
  return 1 - shut * (1 - SHUT);
}

const THOUGHT = 1800;

/** Working, her eyes go from one side to the other, up, every 1.8 s. */
export function thinkingGaze(milliseconds: number): Gaze {
  return gaze(1.4 * Math.cos((2 * Math.PI * milliseconds) / THOUGHT), -1.7);
}
