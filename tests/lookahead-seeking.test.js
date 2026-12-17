import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, STEP_MS, openLookahead } from './fake-lookahead.js';
import { LookaheadSession } from '../src/lookahead.js';

const SEEK_TO = 600;
const SEEK_TIMES = [0, 1.5, 4];
const REQUEST_TIMES = [3, 16];
const PLAYED_BEFORE_SEC = 30;
const PLAYING_WITHIN_SEC = 60;
const WATCHED_SEC = 120;
const SUBTITLES_BACK_SEC = 30;
const FEW_SEEKS = 2;
const open = (options) => openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, ...options });

async function playing(options) {
  const w = await open(options);
  await w.run(PLAYED_BEFORE_SEC);
  for (let waited = 0; w.page.video.paused && waited < PLAYING_WITHIN_SEC; waited += STEP_MS / 1000) await w.run(STEP_MS / 1000);
  assert.equal(w.page.video.paused, false);
  return w;
}

async function seekDuringPlayback(took, takesSec) {
  const w = await playing({ took });
  const before = w.seeks.length;
  const at = w.pageAt;
  w.seek(SEEK_TO, takesSec);
  await w.run(WATCHED_SEC);
  const resumed = w.toggles.find(({ type, at: when }) => type === 'play' && when > at + takesSec);
  return { w, seeks: w.seeks.slice(before), resumedAfter: resumed.at - at };
}

const uncoveredSince = (w, at) => w.played.filter((p) => p.at > at).reduce((sum, p) => sum + p.uncovered, 0);

const instant = new Map();

async function instantResume(took) {
  if (!instant.has(took)) instant.set(took, (await seekDuringPlayback(took, 0)).resumedAfter);
  return instant.get(took);
}

for (const took of REQUEST_TIMES) {
  for (const takesSec of SEEK_TIMES) {
    test(`a seek during playback that takes ${takesSec} s, requests of ${took} s: the shadow tab goes straight to the target once, the video goes on no later`, async () => {
      const { seeks, resumedAfter } = await seekDuringPlayback(took, takesSec);
      assert.deepEqual(seeks.map(({ to }) => to), [SEEK_TO]);
      assert.ok(resumedAfter <= (await instantResume(took)) + STEP_MS / 1000, `resumed ${resumedAfter} s after the seek began`);
    });
  }
}

test('while the origin tab seeks during playback it is not taken for playing on', async () => {
  const w = await playing({ took: 3 });
  w.seek(SEEK_TO, 10);
  await w.run(8);
  assert.equal(w.main.seeking, true);
  assert.equal(w.main.paused, false);
  assert.equal(w.session.playsUncovered(), false);
  assert.equal(w.session.playsOn(), false);
  assert.equal(w.session.progress().target, SEEK_TO);
});

test('the origin tab reports that it is seeking', async () => {
  const w = await playing({ took: 3 });
  w.seek(SEEK_TO, 2);
  await w.run(1);
  assert.equal(w.page.sent.findLast(({ type }) => type === 'main-state').seeking, true);
  await w.run(2);
  assert.equal(w.page.sent.findLast(({ type }) => type === 'main-state').seeking, false);
});

for (const takesSec of SEEK_TIMES) {
  test(`play pressed after a seek that takes ${takesSec} s: subtitles return without a pause`, async () => {
    const w = await playing({ took: 3 });
    w.seek(SEEK_TO, takesSec);
    await w.run(takesSec + 2);
    w.page.video.startPlaying();
    const pressed = w.pageAt;
    await w.run(WATCHED_SEC);
    assert.equal(uncoveredSince(w, pressed + SUBTITLES_BACK_SEC), 0);
    assert.deepEqual(w.toggles.filter(({ type, at }) => type === 'pause' && at > pressed), []);
    assert.ok(w.seeks.length <= FEW_SEEKS, `${w.seeks.length} seeks`);
  });

  test(`a lead of 0 and a seek that takes ${takesSec} s: few seeks, subtitles return, no pause`, async () => {
    const w = await playing({ took: 3, pageOptions: { minLeadSec: 0 } });
    const before = w.seeks.length;
    w.seek(SEEK_TO, takesSec);
    const at = w.pageAt;
    await w.run(WATCHED_SEC);
    assert.ok(w.seeks.length - before <= FEW_SEEKS, `${w.seeks.length - before} seeks`);
    assert.equal(uncoveredSince(w, at + SUBTITLES_BACK_SEC), 0);
    assert.deepEqual(w.toggles.map(({ type }) => type), ['play']);
  });
}
