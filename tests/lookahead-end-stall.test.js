import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, STEP_MS, openLookahead } from './fake-lookahead.js';
import { LookaheadSession } from '../src/lookahead.js';

const DURATION_SEC = 904.24;
const JUMPS_SEC = [0.5, 1.5, 2.47, 3, 5, 8];
const REQUEST_TIMES = [1, 3, 16];
const WARM_UP_SEC = 20;
const TO_END_SEC = 120;
const AFTER_END_SEC = 120;
const BACK_SEC = 60;
const SPOKEN_JUMPS_SEC = [5, 8];
const STEP_SEC = STEP_MS / 1000;
const MIN_PLAY_SEC = 20;
const FAST_REQUEST_SEC = 1;
const JUMP_AFTER_END = 3;
const LINE_SLACK_SEC = 1;
const SETTLE_SEC = 2;
const WAIT_SEC = BACK_SEC / 2 + MIN_PLAY_SEC;

async function stallsAtEnd(took, back, { lateAudio = false } = {}) {
  const w = await openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, duration: DURATION_SEC, took });
  Object.assign(w, { stallsAtEnd: true, lateAudio });
  await w.run(WARM_UP_SEC);
  w.page.video.currentTime = DURATION_SEC - back;
  w.page.video.fire('seeked');
  w.shown = new Set();
  for (let t = 0; t < TO_END_SEC && !w.ended; t += STEP_SEC) {
    await w.run(STEP_SEC);
    w.shown.add(w.page.player.querySelector('.ct-primary').children[0].textContent);
  }
  return w;
}

const waits = (w) => w.page.badgeVisible() && w.page.waitingForSubtitles();

for (const took of REQUEST_TIMES) {
  test(`requests of ${took} s: a click near the end reaches the end when the Titl tab stalls there`, async () => {
    for (const back of JUMPS_SEC) {
      const w = await stallsAtEnd(took, back);
      assert.equal(w.ended, true, `${back} s before the end, stopped at ${w.main.time}, Titl tab at ${w.scout.time}`);
      assert.equal(waits(w), false, `${back} s before the end`);
    }
  });
}

for (const lateAudio of [false, true]) {
  test(`the last spoken line before a stalled end is shown${lateAudio ? ', audio arriving late' : ''}`, async () => {
    for (const back of SPOKEN_JUMPS_SEC) {
      const w = await stallsAtEnd(FAST_REQUEST_SEC, back, { lateAudio });
      const last = w.cues.findLast(({ start }) => start < DURATION_SEC);
      assert.ok(last && last.start >= DURATION_SEC - back - LINE_SLACK_SEC, `${back} s: ${JSON.stringify(last)}`);
      assert.ok(w.shown.has(last.text), `${back} s: ${last.text} not shown`);
      assert.equal(w.ended, true);
    }
  });
}

test('the stalled Titl tab is not sought again once the end is covered, and no stall notice follows', async () => {
  for (const back of JUMPS_SEC) {
    const w = await stallsAtEnd(FAST_REQUEST_SEC, back);
    assert.equal(w.ended, true, `${back} s before the end`);
    const seeks = w.seeks.length;
    const notices = w.notices.length;
    const errors = w.errors.length;
    await w.run(AFTER_END_SEC);
    assert.equal(w.seeks.length, seeks, `${back} s before the end`);
    assert.deepEqual(w.notices.slice(notices).filter((notice) => notice !== null), []);
    assert.deepEqual(w.errors.slice(errors), []);
    assert.equal(waits(w), false);
  }
});

test('a seek back after the stalled end was covered gets subtitles for the new place', async () => {
  const w = await stallsAtEnd(FAST_REQUEST_SEC, JUMP_AFTER_END);
  assert.equal(w.ended, true);
  await w.run(SETTLE_SEC);
  w.ended = false;
  const to = DURATION_SEC - BACK_SEC;
  w.page.video.currentTime = to;
  w.page.video.fire('seeked');
  w.page.video.startPlaying();
  await w.run(WAIT_SEC);
  assert.ok(w.main.time > to + MIN_PLAY_SEC, `stuck at ${w.main.time}`);
  assert.ok(w.cues.some(({ start }) => start >= to - LINE_SLACK_SEC && start < to + MIN_PLAY_SEC), JSON.stringify(w.coverage));
  await w.run(BACK_SEC);
  assert.equal(w.ended, true);
});
