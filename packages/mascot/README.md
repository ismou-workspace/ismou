# @ismou-workspace/mascot

Artemis, Ismou's assistant: a picture that never changes shape, and two eyes that move. No
framework and nothing at run time, so the web (`ui`), the phone's apps and servers draw her the
same.

```ts
import { artemisSvg, pointerGaze } from '@ismou-workspace/mascot';

artemisSvg({ state: 'listens', size: 72 }); // one still SVG
pointerGaze(element.getBoundingClientRect(), { x, y }); // where her eyes go, in view box units
```

Her pictures, 900 px: `@ismou-workspace/mascot/artemis.webp` and `/artemis.png`.

| State     | Her eyes             | Moved by                  |
| --------- | -------------------- | ------------------------- |
| `waits`   | ahead                | `pointerGaze`, `blinkAt`  |
| `listens` | down, along the line | `typingGaze`, `blinkAt`   |
| `thinks`  | up, side to side     | `thinkingGaze`, `blinkAt` |
| `shows`   | down                 | `blinkAt`                 |
| `asleep`  | shut                 | nothing                   |

`ARTEMIS_VIEW_BOX`, `ARTEMIS_EYES`, `ARTEMIS_GAZES`, `ARTEMIS_OUTLINE` and
`ARTEMIS_BODY_DATA_URL` are what a renderer needs to draw her itself.

## Development

`pnpm dev` shows the five states at http://localhost:5190. `pnpm body` writes `src/body.ts` and
`assets/artemis.png` again from `assets/artemis.webp`. `pnpm test`, `pnpm typecheck`,
`pnpm lint`, `pnpm build`.
