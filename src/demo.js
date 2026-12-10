const MOVE_MS = 800;
const CLICK_MS = 250;
const BETWEEN_CLICKS_MS = 120;
const HOLD_MS = 1000;
const END_MS = 2500;
const RECHECK_MS = 200;

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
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
  await sleep(HOLD_MS);
  for (const { click, state, times = 1 } of steps) {
    while (scene.dataset.paused) await sleep(RECHECK_MS);
    if (!active()) return;
    moveTo(cursor, scene.querySelector(click), scene);
    await sleep(MOVE_MS);
    for (let i = 0; i < times; i += 1) {
      cursor.classList.add('click');
      await sleep(CLICK_MS);
      cursor.classList.remove('click');
      await sleep(BETWEEN_CLICKS_MS);
    }
    scene.dataset.state = state;
    await sleep(HOLD_MS);
  }
  await sleep(END_MS);
}

export async function playDemo(scene, { steps, still, active }) {
  const cursor = scene.querySelector('.cursor');
  const playing = () => active() && !document.hidden && !reducedMotion.matches;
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
    const paused = scene.dataset.paused === 'yes';
    button.textContent = paused ? '▶' : '❚❚';
    button.ariaLabel = paused ? play : pause;
  };
  button.addEventListener('click', () => {
    if (scene.dataset.paused) delete scene.dataset.paused;
    else scene.dataset.paused = 'yes';
    render();
  });
  render();
}
