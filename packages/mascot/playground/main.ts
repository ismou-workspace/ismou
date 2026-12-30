/** The five states at three sizes, side by side, their eyes moving as they do in the apps. */
import {
  ARTEMIS_EYES,
  ARTEMIS_GAZES,
  type ArtemisState,
  artemisSvg,
  blinkAt,
  type Gaze,
  pointerGaze,
  thinkingGaze,
  typingGaze,
} from '../src/mascot.ts';

const states = Object.keys(ARTEMIS_GAZES) as ArtemisState[];
const main = document.querySelector('main') as HTMLElement;

const drawn = states.flatMap((state) => {
  const section = document.createElement('section');
  section.innerHTML = `${[340, 72, 40].map((size) => artemisSvg({ state, size })).join('')}<h2>${state}</h2>`;
  main.append(section);
  return [...section.querySelectorAll('svg')].map((svg) => ({ state, svg }));
});

const line = document.querySelector('#line') as HTMLInputElement;
let pointer: { x: number; y: number } | undefined;
addEventListener('pointermove', (event) => {
  pointer = { x: event.clientX, y: event.clientY };
});

function gazeOf(state: ArtemisState, svg: SVGSVGElement, now: number): Gaze {
  if (state === 'waits' && pointer) return pointerGaze(svg.getBoundingClientRect(), pointer);
  if (state === 'listens') return typingGaze(line.value.length);
  if (state === 'thinks') return thinkingGaze(now);
  return ARTEMIS_GAZES[state];
}

function frame(now: number) {
  for (const { state, svg } of drawn) {
    const eyes = svg.querySelector('g') as SVGGElement;
    const { x, y } = gazeOf(state, svg, now);
    eyes.style.transform = `translate(${x}px, ${y}px)`;
    const open = state === 'asleep' ? ARTEMIS_GAZES.asleep.open : blinkAt(now);
    eyes.querySelectorAll('rect').forEach((rect, index) => {
      const eye = ARTEMIS_EYES.rects[index];
      if (!eye) return;
      rect.setAttribute('height', String(eye.height * open));
      rect.setAttribute('y', String(eye.y + (eye.height * (1 - open)) / 2));
      rect.setAttribute('ry', String(eye.rx * open));
    });
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
