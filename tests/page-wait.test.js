import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, ORIGIN, openLookahead } from './fake-lookahead.js';
import { HAVE_ENOUGH_DATA, openYouTube } from './fake-youtube.js';
import { LookaheadSession } from '../src/lookahead.js';
import { describeLookahead } from '../src/debug.js';
import { JOIN_TOLERANCE_SEC } from '../src/coverage.js';
import { MODE } from '../src/settings.js';

const REPORT_MS = 500;
const MIN_LEAD_SEC = 5;
const DURATION_SEC = 600;
const SEEK_TO = 300;
const HOLD_MS = 2000;
const NEAR_END_SEC = 599.5;
const OPTIONS = { showEarlySec: 0, minLeadSec: MIN_LEAD_SEC, language: 'en', translateTo: '', translationEngine: 'chrome', showOriginal: true, blurTranslation: false, subtitleSize: 100 };
const RUNNING = { status: 'running', mode: MODE.LOOKAHEAD };
const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

async function watching(coverage, options = {}, cues = []) {
  const page = openYouTube(A);
  page.video.duration = DURATION_SEC;
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: { ...OPTIONS, ...options } });
  await settle();
  page.send({ type: 'cues', videoId: A, cues, coverage });
  page.video.startPlaying();
  page.tick();
  return page;
}

function report(page) {
  page.advance(REPORT_MS);
  page.tick();
  return JSON.parse(JSON.stringify(page.sent.findLast(({ type }) => type === 'main-state').wait));
}

test('a page playing normally reports that it does not wait and why it is ready', async () => {
  const page = await watching([[0, 60]]);
  const wait = report(page);
  assert.equal(page.video.paused, false);
  assert.deepEqual(wait, {
    waiting: false,
    ranOut: false,
    skipTranslationWait: false,
    resumingByUs: false,
    checkOnPlay: false,
    ready: true,
    readyBy: 'lead',
    time: 0,
    coveredTo: 60,
    transcribedAhead: 60,
    range: [0, 60],
    ranges: 1,
    holdLeftMs: 0,
    holdMs: null,
    lastCuesAgoMs: REPORT_MS,
    cuesMessages: 1,
    playOnFrom: null,
    failedAgoMs: null,
    errorShown: false,
    stallShown: false,
    pressedAgoMs: REPORT_MS,
    minLeadSec: MIN_LEAD_SEC,
    duration: DURATION_SEC,
    seeking: false,
    readyState: HAVE_ENOUGH_DATA,
    hidden: false,
    translationPending: false,
  });
});

test('subtitles to the last part are reported as the reason the page is ready', async () => {
  const page = await watching([[0, DURATION_SEC - 0.5]]);
  assert.equal(report(page).readyBy, 'lastPart');
});

test('after a seek with no subtitles there the page reports that it waits and is not ready', async () => {
  const page = await watching([[0, 60]]);
  page.video.seekTo(SEEK_TO);
  const wait = report(page);
  assert.equal(page.video.paused, true);
  assert.equal(wait.waiting, true);
  assert.equal(wait.ranOut, false);
  assert.equal(wait.ready, false);
  assert.equal(wait.readyBy, null);
  assert.equal(wait.time, SEEK_TO);
  assert.equal(wait.coveredTo, null);
  assert.equal(wait.transcribedAhead, -1);
  assert.equal(wait.range, null);
  assert.equal(wait.ranges, 1);
});

test('a page held after its subtitles arrived reports the hold left and the last hold asked', async () => {
  const page = await watching([[0, 60]]);
  page.video.seekTo(SEEK_TO);
  page.send({ type: 'cues', videoId: A, cues: [], coverage: [[0, 60], [SEEK_TO, SEEK_TO + 20]], holdMs: HOLD_MS });
  const wait = report(page);
  assert.equal(page.video.paused, true);
  assert.equal(wait.waiting, true);
  assert.equal(wait.ready, true);
  assert.equal(wait.readyBy, 'lead');
  assert.equal(wait.holdLeftMs, HOLD_MS - REPORT_MS);
  assert.equal(wait.holdMs, HOLD_MS);
  assert.equal(wait.lastCuesAgoMs, REPORT_MS);
  assert.equal(wait.cuesMessages, 2);
  assert.deepEqual(wait.range, [SEEK_TO, SEEK_TO + 20]);
  assert.equal(wait.ranges, 2);
});

test('near the end of the video the page reports it is ready because the video ends', async () => {
  const page = await watching([[0, 60]]);
  page.video.seekTo(NEAR_END_SEC);
  const wait = report(page);
  assert.equal(page.video.paused, false);
  assert.equal(wait.waiting, false);
  assert.equal(wait.ready, true);
  assert.equal(wait.readyBy, 'end');
  assert.equal(wait.coveredTo, null);
  assert.equal(wait.duration, DURATION_SEC);
});

test('a line waiting for its translation is reported, and why the page covers less than its range', async () => {
  const page = await watching([[0, 60]], { translateTo: 'de', translationEngine: 'llm' }, [{ start: 0, end: 10, text: 'line' }]);
  const wait = report(page);
  assert.equal(page.video.paused, true);
  assert.equal(wait.waiting, true);
  assert.equal(wait.translationPending, true);
  assert.equal(wait.coveredTo, 0);
  assert.equal(wait.transcribedAhead, 60);
  assert.deepEqual(wait.range, [0, 60]);
});

test('the session keeps the page wait and what it last sent to the page for the debug info', async () => {
  const w = await openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, took: 1 });
  await w.run(10);
  assert.equal(w.session.debugInfo().page, null);
  const state = JSON.parse(JSON.stringify(w.page.sent.findLast(({ type }) => type === 'main-state')));
  w.session.onMainState(state);
  const info = w.session.debugInfo();
  assert.deepEqual(info.page, { ...state.wait, at: Date.now() });
  const { mainTime, coveredTo, holdMs, at } = info.sentToPage;
  const last = w.arrivals.at(-1);
  assert.equal(mainTime, last.main);
  assert.equal(coveredTo, last.coverage.find(([a, b]) => mainTime >= a - JOIN_TOLERANCE_SEC && mainTime <= b)?.[1] ?? null);
  assert.equal(typeof holdMs, 'number');
  assert.ok(at <= Date.now());
  const rows = Object.fromEntries(describeLookahead(RUNNING, info));
  assert.match(rows['page wait'], state.wait.waiting ? /^waiting/ : /^not waiting/);
  assert.match(rows['subtitles last sent to page'], /^covered to /);
});

test('a session whose page sends no wait has none in the debug info', async () => {
  const w = await openLookahead(LookaheadSession, { took: 1 });
  await w.run(10);
  const info = w.session.debugInfo();
  assert.equal(info.page, null);
  assert.notEqual(info.sentToPage, null);
  assert.equal(Object.fromEntries(describeLookahead(RUNNING, info))['page wait'], 'not reported (old page script?)');
});
