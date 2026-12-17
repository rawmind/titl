import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, openLookahead } from './fake-lookahead.js';
import { LookaheadSession } from '../src/lookahead.js';

const TIMES = [1, 5, 16, 25];
const SLOW_TIMES = new Set([16, 25]);
const SEEK_TO = 1000;
const FEW_SEEKS = 4;
const LONG_GAP_SEEKS = 6;
const LONG_GAP_SEC = 22;
const open = (options) => openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, ...options });

function seek(w, time) {
  w.page.video.currentTime = time;
  w.page.video.fire('seeked');
}

function assertGoesOn(w, seconds) {
  assert.ok(w.played.some(({ at }) => at > w.pageAt - seconds), `paused for the last ${seconds} s at ${w.main.time}, ${w.seeks.length} seeks`);
}

function assertCapturedAudioSent(w) {
  const heard = new Set(w.requests.flatMap((request) => [...(request.heard ?? [])]));
  const end = w.coverage[0][1];
  const unsent = w.captured.map(({ t0 }) => Math.round(t0)).filter((second) => second < end - 1 && !heard.has(second));
  assert.deepEqual(unsent, []);
}

for (const took of TIMES) {
  for (const lost of [[40, 42], [40, 45], [70, 71.5], [40, 100]]) {
    test(`audio lost from ${lost[0]} to ${lost[1]} s with requests of ${took} s: the video goes on, only the gap is skipped`, async () => {
      const w = await open({ took });
      w.lost = lost;
      await w.run(lost[1] - lost[0] > LONG_GAP_SEC ? 500 : 400);
      assertGoesOn(w, 50);
      assert.ok(w.main.time > lost[1], `stopped at ${w.main.time}`);
      const limit = lost[1] - lost[0] > LONG_GAP_SEC ? LONG_GAP_SEEKS : FEW_SEEKS;
      assert.ok(w.seeks.length <= limit, `${w.seeks.length} seeks`);
      assertCapturedAudioSent(w);
    });
  }
}

for (const took of TIMES) {
  for (const captureOffset of [0, 0.4, 0.75, 1, 1.5]) {
    test(`capture starts ${captureOffset} s after a seek, requests of ${took} s: the video passes the end of the first covered range`, async () => {
      const w = await open({ took });
      w.captureOffset = captureOffset;
      await w.run(120);
      const [[, end]] = w.coverage;
      seek(w, SEEK_TO);
      await w.run(60);
      seek(w, end - 6);
      await w.run(SLOW_TIMES.has(took) ? 400 : 100);
      assertGoesOn(w, 50);
      assert.ok(w.main.time > end + 30, `stopped at ${w.main.time}, range ended at ${end}`);
      assert.ok(w.seeks.length <= FEW_SEEKS, `${w.seeks.length} seeks`);
    });
  }
}
