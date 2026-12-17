import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, B, ORIGIN, STEP_MS, openLookahead } from './fake-lookahead.js';
import { openYouTube } from './fake-youtube.js';
import { BUFFER_PAUSE_MARGIN_SEC, BUFFER_PAUSE_MIN_MS, BUFFER_WINDOWS, LookaheadSession, LookaheadTranscriber, NOTICE, NO_AUDIO_LIMIT_MS, RETRY_DELAY_MS, SLOW_CLEAR_RATIO, SLOW_REQUESTS, SpeedCheck } from '../src/lookahead.js';
import { DEFAULTS, ENGINE, MODE } from '../src/settings.js';
import { ERROR_CODE, SOURCE } from '../src/diagnostics.js';

const TIMES = [5, 10, 14, 16, 18, 25, 29];
const FIVE_MINUTES = 300;
const LONG_RUN = 180;
const SLOW = 16;
const VERY_SLOW = 29;
const BLOCK_SEC = 1;
const BUFFER_LIMIT_SEC = DEFAULTS.maxWindowSec * BUFFER_WINDOWS + BUFFER_PAUSE_MARGIN_SEC;
const FIRST_REQUEST = /\bLine0x/;
const open = (options) => openLookahead(LookaheadSession, options);
const slowErrors = (w) => w.errors.filter(([, code]) => code === ERROR_CODE.WHISPER_SLOW);
const throwing = () => {
  throw new TypeError('connection refused');
};

function assertNoFlipping(w) {
  const gaps = w.flips.slice(1).map(({ at }, i) => at - w.flips[i].at);
  assert.ok(gaps.every((gap) => gap >= BUFFER_PAUSE_MIN_MS / 1000 && gap > STEP_MS / 1000), `play and pause ${gaps} s apart`);
}

function assertNothingLostOrRepeated(w) {
  assert.equal(w.seeks.length, 0);
  assert.equal(w.coverage.length, 1);
  assert.equal(w.coverage[0][0], 0);
  const { rate } = w.scout;
  let from = 0;
  for (const request of w.requests) {
    if (request.seconds === undefined) continue;
    assert.ok(Math.abs(request.first - from) <= rate, `request ${request.id} starts at ${request.first}, expected ${from}`);
    assert.ok(Math.abs(request.last - (from + (request.seconds - 1) * rate)) <= rate, `request ${request.id} ends at ${request.last}`);
    const done = w.arrivals[request.id];
    if (done) from = done.coverage[0][1];
  }
}

for (const rate of [1, 2]) {
  for (const origin of [ORIGIN.PAUSED, ORIGIN.WAITS]) {
    for (const took of TIMES) {
      test(`requests of ${took} s, origin tab ${origin}, rate ${rate}: subtitles without gaps, seeks, repeated audio or flipping`, async () => {
        const w = await open({ took, origin, rate });
        await w.run(LONG_RUN);
        assert.ok(w.cues.length >= 4, `${w.cues.length} cues`);
        assertNothingLostOrRepeated(w);
        assertNoFlipping(w);
        assert.ok(w.maxBuffered <= BUFFER_LIMIT_SEC + BLOCK_SEC, `buffered ${w.maxBuffered}`);
        if (origin === ORIGIN.WAITS) assert.ok(w.main.time > 30, `origin tab reached ${w.main.time}`);
      });
    }
  }

  for (const took of TIMES) {
    test(`requests of ${took} s with the real overlay, rate ${rate}: subtitles go on, only watched video is skipped`, async () => {
      const w = await open({ took, origin: ORIGIN.PAGE, rate });
      await w.run(LONG_RUN);
      assert.equal(w.seeks.length, 0);
      assertNoFlipping(w);
      assert.equal(w.coverage[0][0], 0);
      assert.ok(w.arrivals.length >= Math.floor(LONG_RUN / (took + DEFAULTS.lookaheadWindowSec)));
      for (const { main, coverage } of w.arrivals) {
        if (coverage.length > 1) assert.ok(coverage.at(-1)[0] <= main, `skipped up to ${coverage.at(-1)[0]} with the origin tab at ${main}`);
      }
      assert.ok(w.maxBuffered <= BUFFER_LIMIT_SEC + DEFAULTS.maxWindowSec + DEFAULTS.requestTimeoutSec, `buffered ${w.maxBuffered}`);
    });
  }
}

test('when behind, the next request gets a full window', async () => {
  const w = await open({ took: SLOW, origin: ORIGIN.WAITS });
  await w.run(FIVE_MINUTES);
  assert.ok(w.requests.slice(1).every(({ seconds }) => seconds === undefined || seconds === DEFAULTS.maxWindowSec));
});

test('the buffer stays bounded during a request that takes the full timeout, and the audio is tried again', async () => {
  const w = await open({ took: (id) => (id === 0 ? DEFAULTS.requestTimeoutSec : 1) });
  await w.run(DEFAULTS.lookaheadWindowSec + DEFAULTS.requestTimeoutSec - 1);
  assert.equal(w.requests.length, 1);
  assert.equal(w.scout.paused, true);
  assert.ok(w.maxBuffered <= BUFFER_LIMIT_SEC + BLOCK_SEC);
  await w.run(60);
  assert.deepEqual(w.statuses.slice(0, 2), ['whisper-server timed out', null]);
  assert.equal(w.requests[1].first, 0);
  assert.equal(w.coverage[0][0], 0);
  assert.equal(w.seeks.length, 0);
});

test('a request that fails while the Titl tab is paused is retried and ends in subtitles', async () => {
  const w = await open({ took: VERY_SLOW });
  const { answer } = w;
  w.answer = throwing;
  await w.run(DEFAULTS.lookaheadWindowSec + VERY_SLOW);
  assert.equal(w.scout.paused, true);
  w.answer = answer;
  w.took = 1;
  await w.run(20);
  assert.ok(w.statuses[0].startsWith('Cannot reach whisper-server'));
  assert.equal(w.statuses.at(-1), null);
  assert.ok(w.cues.length > 0);
  assert.equal(w.coverage[0][0], 0);
  assert.equal(w.scout.paused, false);
});

test('a dead server is called with a pause between tries, with the error shown each time', async () => {
  const w = await open({ took: 0, answer: throwing });
  await w.run(FIVE_MINUTES);
  const gaps = w.requests.slice(1).map(({ at }, i) => at - w.requests[i].at);
  assert.ok(Math.min(...gaps) >= RETRY_DELAY_MS / 1000, `tries ${Math.min(...gaps)} s apart`);
  assert.ok(w.requests.length > 50);
  assert.equal(w.scout.paused, true);
  assert.equal(w.statuses.length, w.session.transcriber.stats.failures);
  assert.deepEqual(w.notices, []);
  assert.ok(w.maxBuffered <= BUFFER_LIMIT_SEC + BLOCK_SEC);
});

test('nothing is retried after the session stops', async () => {
  const w = await open({ took: 0, answer: throwing });
  await w.run(30);
  const before = w.requests.length;
  w.session.stop();
  await w.run(60);
  assert.equal(w.requests.length, before);
});

for (const [name, change, from] of [
  ['a seek', { time: 900 }, 900],
  ['a video change', { videoId: B, time: 0 }, 0],
]) {
  test(`after ${name} the failed audio is not retried`, async () => {
    const w = await open({ took: 0, answer: throwing });
    await w.run(40);
    const before = w.requests.length;
    Object.assign(w.main, change);
    await w.run(40);
    const later = w.requests.slice(before);
    assert.ok(later.length > 1);
    assert.ok(later.every(({ first }) => Math.abs(first - from) <= 1), JSON.stringify(later.map(({ first }) => first)));
  });

  test(`${name} during a slow request: no cue from before, subtitles for the new place`, async () => {
    const w = await open({ took: SLOW });
    await w.run(DEFAULTS.lookaheadWindowSec + 2);
    assert.equal(w.requests.length, 1);
    Object.assign(w.main, change);
    await w.run(60);
    assert.ok(w.cues.length > 0);
    assert.ok(w.cues.every((cue) => cue.start >= from && cue.videoId === w.main.videoId));
    assert.deepEqual(w.cues.map(({ text }) => text).filter((text) => FIRST_REQUEST.test(text)), []);
    assert.equal(w.coverage[0][0], from);
  });
}

test('seeking a little back to a part that was never captured goes there at once', async () => {
  const w = await open({ took: SLOW, time: 100 });
  await w.run(12);
  w.main.time = 90;
  await w.run(1);
  assert.deepEqual(w.seeks.map(({ to }) => to), [90]);
  await w.run(60);
  assert.equal(w.coverage[0][0], 90);
});

test('seeking back goes there at once while the Titl tab is only a little ahead', async () => {
  const w = await open({ took: SLOW, time: 100 });
  await w.run(5);
  w.main.time = 95;
  assert.ok(w.scout.time < 95 + DEFAULTS.maxWindowSec);
  await w.run(1);
  assert.deepEqual(w.seeks.map(({ to }) => to), [95]);
  await w.run(60);
  assert.equal(w.coverage[0][0], 95);
});

test('seeking inside the buffered audio keeps it', async () => {
  const w = await open({ took: VERY_SLOW });
  await w.run(30);
  w.main.time = 15;
  await w.run(80);
  assert.equal(w.seeks.length, 0);
  assert.ok(w.coverage.some(([start, end]) => start <= 15 && end > 15));
});

for (const took of TIMES) {
  test(`the last short part of a video is transcribed with requests of ${took} s`, async () => {
    const duration = 53;
    const w = await open({ took, duration });
    await w.run(FIVE_MINUTES);
    assert.deepEqual(w.coverage, [[0, duration]]);
    assertNothingLostOrRepeated(w);
    assert.deepEqual([w.notices, w.session.transcriber.buffered()], [[], 0]);
  });
}

test('a failed request for the last part is retried after the video ended', async () => {
  const duration = 11;
  const w = await open({ took: 1, duration });
  await w.run(10);
  const { answer } = w;
  w.answer = throwing;
  await w.run(10);
  assert.ok(w.coverage[0][1] < duration - 1);
  w.answer = answer;
  await w.run(10);
  assert.deepEqual(w.coverage, [[0, duration]]);
});

for (const [name, setUp] of [
  ['requests that return no text', (w) => { w.answer = () => []; }],
  ['silent audio', (w) => { w.silent = true; }],
]) {
  test(`the Titl tab goes on after ${name}`, async () => {
    const w = await open({ took: VERY_SLOW });
    await w.run(37);
    assert.equal(w.scout.paused, true);
    setUp(w);
    await w.run(FIVE_MINUTES);
    assert.ok(w.coverage[0][1] > DEFAULTS.maxLeadSec - 10, `covered to ${w.coverage[0][1]}`);
    assert.equal(w.seeks.length, 0);
  });
}

test('an ad that starts while the Titl tab is paused gets played, and the tab goes on after it', async () => {
  const w = await open({ took: VERY_SLOW, origin: ORIGIN.WAITS });
  await w.run(34);
  assert.equal(w.scout.paused, true);
  w.scout.ad = true;
  await w.run(2);
  assert.equal(w.scout.paused, false);
  await w.run(10);
  w.scout.ad = false;
  await w.run(FIVE_MINUTES);
  assertNothingLostOrRepeated(w);
  assert.ok(w.coverage[0][1] > 60);
});

test('a long ad in the origin tab does not let the buffer grow', async () => {
  const w = await open({ took: VERY_SLOW });
  await w.run(5);
  w.main.ad = true;
  await w.run(FIVE_MINUTES);
  assert.ok(w.maxBuffered <= BUFFER_LIMIT_SEC + BLOCK_SEC);
  w.main.ad = false;
  const { length } = w.requests;
  await w.run(60);
  assert.ok(w.requests.length > length || w.coverage[0][1] >= DEFAULTS.maxLeadSec - 10);
});

test('audio lost in the Titl tab is captured again without dropping what is buffered', async () => {
  const w = await open({ took: SLOW, origin: ORIGIN.WAITS });
  await w.run(15);
  w.skipAudio = 4;
  await w.run(FIVE_MINUTES);
  assert.deepEqual(w.seeks.map(({ to }) => to), [15]);
  assert.equal(w.coverage.length, 1);
  assert.equal(w.requests[1].first, 4);
  assert.equal(w.requests[1].seconds, DEFAULTS.maxWindowSec);
  assert.ok(w.cues.some(({ text }) => FIRST_REQUEST.test(text)));
});

test('a change of playback rate during a slow request keeps the buffered audio', async () => {
  const w = await open({ took: SLOW, origin: ORIGIN.WAITS });
  await w.run(20);
  w.main.rate = 2;
  await w.run(FIVE_MINUTES);
  assert.equal(w.seeks.length, 0);
  assert.equal(w.coverage.length, 1);
  assert.ok(w.cues.some(({ text }) => FIRST_REQUEST.test(text)));
  assert.ok(w.coverage[0][1] > 100);
});

test('a small drift after a pause does not throw the buffer away', () => {
  const t = new LookaheadTranscriber(DEFAULTS, { transcribe: () => new Promise(() => {}), onCues: () => {}, onError: assert.fail });
  const samples = new Float32Array(16000).fill(0.3);
  for (let i = 0; i < 12; i++) t.addAudio({ t0: i, rate: 1, samples });
  const { gen } = t;
  t.addAudio({ t0: 12.4, rate: 1, samples });
  t.addAudio({ t0: 13, rate: 1, samples });
  assert.equal(t.gen, gen);
  assert.equal(t.commitT, 0);
  assert.equal(t.end(), 14);
});

test('no stall notice while Titl paused the Titl tab itself, also between retries', async () => {
  for (const answer of [undefined, throwing]) {
    const w = await open({ took: VERY_SLOW, answer });
    await w.run(FIVE_MINUTES);
    assert.deepEqual(w.notices, []);
  }
});

test('no stall notice while Titl paused the Titl tab and every connection is refused at once', async () => {
  const w = await open({ took: VERY_SLOW });
  await w.run(30);
  assert.equal(w.requests.length, 1);
  globalThis.fetch = async () => throwing();
  await w.run(30);
  for (let sec = 0; sec < FIVE_MINUTES; sec += STEP_MS / 1000) {
    await w.run(STEP_MS / 1000);
    assert.deepEqual([w.scout.paused, w.session.transcriber.busy], [true, false]);
    assert.equal(w.session.audioNeeded(Date.now()), false);
  }
  assert.ok(w.session.transcriber.stats.failures > 50);
  assert.deepEqual(w.notices, []);
});

test('the stall notice still appears when the Titl tab should go on and does not', async () => {
  const w = await open({ took: VERY_SLOW, origin: ORIGIN.WAITS });
  await w.run(37);
  assert.equal(w.scout.paused, true);
  w.plays = false;
  w.took = 1;
  await w.run(10);
  assert.deepEqual(w.notices, []);
  await w.run(NO_AUDIO_LIMIT_MS / 1000 + VERY_SLOW);
  assert.deepEqual(w.notices, [NOTICE.SCOUT_PAUSED]);
});

test('several slow requests are reported once, and fast ones take the notice away', async () => {
  const w = await open({ took: SLOW, origin: ORIGIN.WAITS });
  await w.run(DEFAULTS.lookaheadWindowSec + SLOW * SLOW_REQUESTS + 1);
  assert.deepEqual(w.slow, []);
  await w.run(SLOW);
  assert.deepEqual(w.slow, [true]);
  assert.deepEqual(slowErrors(w), [[SOURCE.LOOKAHEAD, ERROR_CODE.WHISPER_SLOW]]);
  w.took = 1;
  await w.run(60);
  assert.deepEqual(w.slow, [true, false]);
  w.took = SLOW;
  await w.run(FIVE_MINUTES);
  assert.deepEqual(w.slow, [true, false, true]);
  assert.equal(slowErrors(w).length, 1);
});

test('one slow first request is not a slow computer', async () => {
  const w = await open({ took: (id) => (id === 0 ? VERY_SLOW : 2), origin: ORIGIN.WAITS });
  await w.run(FIVE_MINUTES);
  assert.deepEqual([w.slow, w.errors], [[], []]);
});

test('a computer that keeps up with larger windows is not called slow', async () => {
  const answer = ({ seconds }, id) => [{ start: 0, end: seconds - 1, text: `Line${id} said${id}.` }];
  const w = await open({ took: 10, origin: ORIGIN.WAITS, answer });
  await w.run(FIVE_MINUTES);
  assert.deepEqual(w.slow, []);
  assert.ok(w.main.time > FIVE_MINUTES - 30);
});

test('the same requests are too slow at a higher playback rate', () => {
  const speed = new SpeedCheck();
  for (let i = 0; i <= SLOW_REQUESTS; i++) speed.record({ tookSec: 8, videoSec: 12, fullWindow: true }, 1);
  assert.equal(speed.update(1), false);
  assert.equal(speed.update(2), true);
  assert.equal(speed.update(1), false);
});

const full = (tookSec, videoSec = 12) => ({ tookSec, videoSec, fullWindow: true });
const speedAfter = (...requests) => {
  const speed = new SpeedCheck();
  for (const request of requests) {
    speed.record(request, 1);
    speed.update(1);
  }
  return speed;
};

test('the first request only warms up and never counts', () => {
  const slow = Array.from({ length: SLOW_REQUESTS }, () => full(16));
  assert.equal(speedAfter(...slow).slow, false);
  assert.equal(speedAfter(...slow, full(16)).slow, true);
  assert.equal(speedAfter(full(VERY_SLOW), full(6), full(6)).requests.length, 2);
});

test('a slow computer is called fast again only clearly below real time', () => {
  const slow = Array.from({ length: SLOW_REQUESTS + 1 }, () => full(16));
  const times = (ratio) => Array.from({ length: SLOW_REQUESTS }, () => full(12 * ratio));
  const between = (1 + SLOW_CLEAR_RATIO) / 2;
  assert.equal(speedAfter(full(1), ...times(between)).slow, false);
  assert.equal(speedAfter(...slow, ...times(between)).slow, true);
  assert.equal(speedAfter(...slow, ...times(SLOW_CLEAR_RATIO - 0.05)).slow, false);
});

test('slow requests for short windows say nothing about the speed, fast ones do', () => {
  const short = (tookSec) => ({ tookSec, videoSec: 4, fullWindow: false });
  const times = (tookSec) => Array.from({ length: SLOW_REQUESTS }, () => short(tookSec));
  assert.deepEqual(speedAfter(full(1), ...times(6)).requests, []);
  assert.equal(speedAfter(full(1), ...times(6)).slow, false);
  assert.equal(speedAfter(full(1), ...times(1)).requests.length, SLOW_REQUESTS);
});

async function waitingPage() {
  const page = openYouTube(A);
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: { ...DEFAULTS } });
  page.video.startPlaying();
  page.tick();
  assert.ok(page.waitingForSubtitles());
  return page;
}

test('the slow-computer text replaces the preparing text only while the video waits for subtitles', async () => {
  const page = await waitingPage();
  page.send({ type: 'slow', slow: true });
  assert.equal(page.badge(), 'transcriptionSlow');
  page.send({ type: 'slow', slow: false });
  assert.ok(page.waitingForSubtitles());
  page.send({ type: 'slow', slow: true });
  page.send({ type: 'cues', videoId: A, cues: [], coverage: [[0, 8]] });
  assert.equal(page.video.paused, false);
  assert.equal(page.badge(), '');
  page.tick();
  assert.equal(page.badgeVisible(), false);
});

test('the slow-computer text is not shown while the video waits only for a translation', async () => {
  const page = openYouTube(A);
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: { ...DEFAULTS, language: 'en', translateTo: 'ru', translationEngine: ENGINE.LLM } });
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  page.video.startPlaying();
  page.tick();
  page.send({ type: 'slow', slow: true });
  assert.equal(page.badge(), 'transcriptionSlow');
  page.send({ type: 'cues', videoId: A, cues: [{ start: 0, end: 5, text: 'Hello there.' }], coverage: [[0, 20]] });
  page.tick();
  assert.equal(page.video.paused, true);
  assert.ok(page.waitingForSubtitles(), page.badge());
});

test('the slow-computer text is not shown in live mode', () => {
  const page = openYouTube(A);
  page.send({ type: 'overlay-start', mode: MODE.LIVE, options: { ...DEFAULTS } });
  page.video.startPlaying();
  page.send({ type: 'slow', slow: true });
  assert.equal(page.badge(), '');
  page.tick();
  assert.equal(page.badgeVisible(), false);
});

test('errors, stall notices and the ad text come before the slow-computer text', async () => {
  const page = await waitingPage();
  page.send({ type: 'slow', slow: true });
  page.send({ type: 'notice', notice: NOTICE.SCOUT_PAUSED });
  assert.equal(page.badge(), NOTICE.SCOUT_PAUSED);
  page.send({ type: 'status', error: 'whisper-server stopped' });
  assert.equal(page.badge(), '⚠ whisper-server stopped');
  page.send({ type: 'scout-ad', ad: true, skippable: false });
  assert.equal(page.badge(), 'preparingDuringAd');
  page.send({ type: 'scout-ad', ad: false, skippable: false });
  page.send({ type: 'status', error: null });
  page.send({ type: 'notice', notice: null });
  assert.equal(page.badge(), 'transcriptionSlow');
});

test('stopping forgets that the computer is slow', async () => {
  const page = await waitingPage();
  page.send({ type: 'slow', slow: true });
  page.send({ type: 'overlay-stop' });
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: { ...DEFAULTS } });
  page.video.startPlaying();
  page.tick();
  assert.notEqual(page.badge(), 'transcriptionSlow');
});
