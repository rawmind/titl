const MOVE_MS = 800;
const CLICK_MS = 250;
const BETWEEN_CLICKS_MS = 120;
const HOLD_MS = 1000;
const END_MS = 2500;
const RECHECK_MS = 200;
const PAUSED = 'paused';

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function hold(scene, ms) {
  await sleep(ms);
  while (document.hidden || scene.classList.contains(PAUSED)) await sleep(RECHECK_MS);
}

function moveTo(cursor, target, scene) {
  const from = scene.getBoundingClientRect();
  const to = target.getBoundingClientRect();
  const x = to.left + to.width / 2 - from.left - scene.clientLeft;
  const y = to.top + to.height / 2 - from.top - scene.clientTop;
  cursor.style.transform = `translate(${x}px, ${y}px)`;
}

async function playOnce(scene, cursor, steps, active) {
  scene.dataset.state = '';
  cursor.style.transform = '';
  await hold(scene, HOLD_MS);
  for (const { click, state, times = 1 } of steps) {
    if (!active()) return;
    moveTo(cursor, scene.querySelector(click), scene);
    await hold(scene, MOVE_MS);
    for (let i = 0; i < times; i += 1) {
      cursor.classList.add('click');
      await sleep(CLICK_MS);
      cursor.classList.remove('click');
      await sleep(BETWEEN_CLICKS_MS);
    }
    scene.dataset.state = state;
    await hold(scene, HOLD_MS);
  }
  await hold(scene, END_MS);
}

export async function playDemo(scene, { steps, still, active }) {
  const cursor = scene.querySelector('.cursor');
  const playing = () => active() && !reducedMotion.matches;
  for (;;) {
    const on = playing();
    scene.classList.toggle('still', !on);
    if (on) {
      await playOnce(scene, cursor, steps(), playing);
    } else {
      scene.dataset.state = still;
      await sleep(RECHECK_MS);
    }
  }
}

export function pauseButton(button, scene, { pause, play }) {
  const render = () => {
    const paused = scene.classList.contains(PAUSED);
    button.textContent = paused ? '▶' : '❚❚';
    button.ariaLabel = paused ? play : pause;
  };
  button.addEventListener('click', () => {
    scene.classList.toggle(PAUSED);
    render();
  });
  render();
}
