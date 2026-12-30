/** The box her picture, her outline and her eyes are set in, in the units every gaze is in. */
export const ARTEMIS_VIEW_BOX = '1.6 1.2 21.6 21.6';

/** Her two eyes, open and at rest. `shadow` is a CSS filter; its `em` is her width. */
export const ARTEMIS_EYES = {
  colour: '#fbf9fc',
  shadow: 'drop-shadow(0 .012em .02em #5a004659)',
  rects: [
    { x: 8.815, y: 6.85, width: 1.95, height: 5.1, rx: 0.975 },
    { x: 13.235, y: 6.85, width: 1.95, height: 5.1, rx: 0.975 },
  ],
} as const;
