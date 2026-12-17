import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, openLookahead } from './fake-lookahead.js';
import { LookaheadSession } from '../src/lookahead.js';
import { QualityCounter } from '../src/quality.js';
import { DIAGNOSTICS_KEY, changes, diagnosticParams, diagnosticsSettled, recordDiagnostics } from '../src/diagnostics.js';

const DURATION_SEC = 600;
const FIRST_SEEK_SEC = 300;
const SECOND_SEEK_SEC = 450;

function fakeStorage() {
  const store = {};
  globalThis.chrome.storage = {
    local: {
      get: async (key) => ({ [key]: structuredClone(store[key]) }),
      set: async (items) => Object.assign(store, structuredClone(items)),
    },
  };
  return store;
}

test('a session with waits, a play during a wait and a stop during a wait stores its counters', async () => {
  const quality = new QualityCounter();
  quality.run(Date.now());
  const w = await openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, duration: DURATION_SEC, took: 2, pageReports: true, quality });
  await w.run(30);
  assert.equal(w.page.waitingForSubtitles(), false);
  w.seek(FIRST_SEEK_SEC);
  await w.run(3);
  assert.equal(w.page.waitingForSubtitles(), true);
  w.page.video.startPlaying();
  await w.run(20);
  w.seek(SECOND_SEEK_SEC);
  await w.run(3);
  assert.equal(w.page.waitingForSubtitles(), true);
  quality.userStopped();
  quality.stop();
  w.session.stop();

  const store = fakeStorage();
  await recordDiagnostics(changes.quality(quality.take()), { seed: async () => ({ since: '1.2.3' }), onChange: async () => {} });
  await diagnosticsSettled();
  const stored = store[DIAGNOSTICS_KEY];
  assert.deepEqual(stored.waits, { total: 3, long: 1, veryLong: 0 });
  assert.deepEqual(stored.gaveUp, { user: 1, stop: 1 });
  assert.deepEqual(stored.watches, {});
  assert.equal(stored.watchedMs, 56_000);
  const params = diagnosticParams(stored);
  assert.deepEqual([params.waits, params.gaveup, params.watched, params.last, params.trfail], ['3.1.0', '1.1', '1', '1', '0']);
  assert.ok(Number(params.cover) > 0 && Number(params.cover) < 100, params.cover);
  assert.equal(params.watch, undefined);
});
