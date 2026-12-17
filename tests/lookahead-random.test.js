import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, openLookahead } from './fake-lookahead.js';
import { LookaheadSession } from '../src/lookahead.js';
import { DEFAULTS } from '../src/settings.js';

const SEEDS = [1, 2, 24, 26, 71, 97, 163, 277];
const ACTIONS = 12;
const DURATION_SEC = 1200;
const RECOVERY_SEC = 250;
const BASE_SEEKS = 4;
const FAILURE_RATE = 0.15;
const REQUEST_TIMES = [1, 3, 8, 16, 25];

function random(seed) {
  let state = seed * 2654435761;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function act(w, next) {
  const { video } = w.page;
  const pick = (list) => list[Math.floor(next() * list.length)];
  const actions = {
    seek: () => {
      video.currentTime = Math.floor(next() * (DURATION_SEC - 400) * 4) / 4;
      video.fire('seeked');
    },
    pause: () => {
      if (video.paused) return;
      video.pause();
      w.userPaused = true;
    },
    play: () => {
      w.userPaused = false;
      video.startPlaying();
    },
    rate: () => {
      w.main.rate = pick([0.75, 1, 1.5, 2]);
      video.playbackRate = w.main.rate;
    },
    lose: () => {
      const from = w.scout.time + next() * 20;
      w.lost = [from, from + pick([0.5, 1.5, 4, 12, 30])];
    },
  };
  actions[pick(Object.keys(actions))]();
}

for (const seed of SEEDS) {
  test(`random use, seed ${seed}: never stuck, never started against the user, few seeks`, async () => {
    const next = random(seed);
    const took = REQUEST_TIMES[seed % REQUEST_TIMES.length];
    const w = await openLookahead(LookaheadSession, {
      origin: ORIGIN.PAGE,
      duration: DURATION_SEC,
      took: () => (next() < FAILURE_RATE ? DEFAULTS.requestTimeoutSec : took * (0.7 + next() * 0.6)),
      pageOptions: { minLeadSec: seed % 4 === 0 ? 0 : DEFAULTS.minLeadSec },
    });
    Object.assign(w, { userPaused: false, seekDelay: next() * 2, captureOffset: next() * 1.5 });
    const startedByTitl = [];
    w.page.video.addEventListener('play', () => {
      if (w.userPaused) startedByTitl.push(w.pageAt);
    });
    for (let i = 0; i < ACTIONS; i++) {
      act(w, next);
      await w.run(5 + next() * 25);
      if (w.userPaused) assert.equal(w.page.video.paused, true);
    }
    w.userPaused = false;
    w.page.video.startPlaying();
    const { currentTime } = w.page.video;
    await w.run(RECOVERY_SEC);
    assert.ok(w.ended || w.main.time > currentTime + 20, `stuck at ${w.main.time}, was at ${currentTime}`);
    assert.ok(w.played.some(({ at }) => at > w.pageAt - 100) || w.ended, `paused for 100 s at ${w.main.time}`);
    assert.ok(w.seeks.length <= BASE_SEEKS + ACTIONS, `${w.seeks.length} seeks`);
    assert.deepEqual(startedByTitl, []);
  });
}
