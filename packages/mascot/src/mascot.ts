/**
 * Artemis: a picture that never changes shape, and two eyes that move. No framework and nothing at
 * run time, so the web, the phone's apps and servers draw her the same.
 */
export { ARTEMIS_BODY_DATA_URL } from './body.ts';
export { ARTEMIS_EYES, ARTEMIS_VIEW_BOX } from './eyes.ts';
export {
  ARTEMIS_GAZES,
  type ArtemisState,
  blinkAt,
  type Gaze,
  pointerGaze,
  thinkingGaze,
  typingGaze,
} from './gaze.ts';
export { ARTEMIS_OUTLINE } from './outline.ts';
export { artemisSvg } from './svg.ts';
