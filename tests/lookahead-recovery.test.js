import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, B, ORIGIN, openLookahead } from './fake-lookahead.js';
import { openYouTube } from './fake-youtube.js';
import { LookaheadSession } from '../src/lookahead.js';
import { DEFAULTS, MODE } from '../src/settings.js';

const SLOW_TIMES = [16, 25];
const KEEPS_UP = [1, 2, 3, 4, 5];
const SLOWER = [6, 7, 8, 9, 10];
const TICK_SEC = 0.25;
const LAST_PART_SEC = 100;
const SUBTITLES_BACK_SEC = 30;
const SEEK_TO = 1000;
const FEW_SEEKS = 4;
const STALE_LEVEL = 9000;
const STALE_SECOND = 875;
const OPTIONS = { showEarlySec: 0, minLeadSec: 3, language: 'en', translateTo: '', translationEngine: 'chrome', showOriginal: true, blurTranslation: false, subtitleSize: 100 };
const open = (options) => openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, ...options });
const throwing = () => {
  throw new TypeError('connection refused');
};
const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

function seek(w, time) {
  w.page.video.currentTime = time;
  w.page.video.fire('seeked');
}

const uncoveredSince = (w, at) => w.played.filter((p) => p.at > at && p.from < w.main.duration - 1).reduce((sum, p) => sum + p.uncovered, 0);
const playedSince = (w, at) => w.played.filter((p) => p.at > at).length * TICK_SEC;
const pausesSince = (w, at) => w.toggles.filter((toggle) => toggle.type === 'pause' && toggle.at > at);

function assertGoesOn(w, seconds) {
  const played = playedSince(w, w.pageAt - seconds);
  assert.ok(played > 0, `paused for the last ${seconds} s at ${w.main.time}, ${w.seeks.length} seeks`);
}

test('one request that times out does not end subtitles for the rest of the video', async () => {
  const cycle = [10, 14, 16, 20, 25];
  const w = await open({ took: (id) => (id === 2 ? DEFAULTS.requestTimeoutSec : cycle[id % cycle.length]) });
  await w.run(600);
  assert.equal(uncoveredSince(w, w.pageAt - LAST_PART_SEC), 0);
  assertGoesOn(w, LAST_PART_SEC);
  const cleared = w.statuses.indexOf(null, w.statuses.findIndex((error) => error !== null));
  assert.ok(cleared > 0);
  assert.equal(w.seeks.length, 0);
});

async function ranOutPage() {
  const page = openYouTube(A);
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: OPTIONS });
  await settle();
  const cover = (end) => page.send({ type: 'cues', videoId: A, cues: [], coverage: [[0, end]] });
  const play = (seconds) => {
    for (let i = 0; i < seconds / TICK_SEC; i++) {
      if (!page.video.paused) page.video.currentTime += TICK_SEC;
      page.advance(TICK_SEC * 1000);
      page.tick();
    }
  };
  cover(20);
  page.video.startPlaying();
  play(30);
  assert.equal(page.video.paused, true);
  return { page, cover, play };
}

test('playing on because of a failure ends with the failure, playing on because of the user does not', async () => {
  for (const byUser of [false, true]) {
    const { page, play } = await ranOutPage();
    if (byUser) page.video.startPlaying();
    page.send({ type: 'status', error: 'whisper-server timed out' });
    play(8);
    assert.equal(page.video.paused, false);
    page.send({ type: 'status', error: null });
    play(1);
    assert.equal(page.video.paused, !byUser);
  }
});

for (const took of KEEPS_UP) {
  for (const [after, seekDelay] of [[0.5, 0], [2, 0], [2, 1.5], [7, 0]]) {
    test(`play pressed ${after} s after a seek, requests of ${took} s, shadow tab starts after ${seekDelay} s: subtitles return without a pause`, async () => {
      const w = await open({ took });
      w.seekDelay = seekDelay;
      await w.run(30);
      seek(w, SEEK_TO);
      await w.run(after);
      w.page.video.startPlaying();
      const pressed = w.pageAt;
      await w.run(150);
      assert.equal(uncoveredSince(w, pressed + SUBTITLES_BACK_SEC), 0);
      assert.deepEqual(pausesSince(w, pressed), []);
      assert.ok(w.seeks.length <= 2, `${w.seeks.length} seeks`);
    });
  }
}

for (const took of [...SLOWER, ...SLOW_TIMES]) {
  test(`play pressed after a seek, slow requests of ${took} s: no seek loop, subtitles return, and a later seek waits again`, async () => {
    const w = await open({ took });
    await w.run(60);
    seek(w, SEEK_TO);
    await w.run(2);
    w.page.video.startPlaying();
    await w.run(300);
    assert.equal(uncoveredSince(w, w.pageAt - LAST_PART_SEC * 2), 0);
    assertGoesOn(w, LAST_PART_SEC);
    assert.ok(w.seeks.length <= 3, `${w.seeks.length} seeks`);
    seek(w, SEEK_TO * 2);
    const at = w.pageAt;
    await w.run(200);
    assert.ok(pausesSince(w, at - TICK_SEC).length > 0);
    assert.equal(uncoveredSince(w, at), 0);
    assert.ok(playedSince(w, at) > 0);
  });
}

test('a failure after a stop is not shown', async () => {
  const w = await open({ took: DEFAULTS.requestTimeoutSec });
  await w.run(15);
  w.session.stop();
  w.page.send({ type: 'overlay-stop' });
  await w.run(40);
  assert.equal(w.page.badge(), '');
  assert.deepEqual(w.statuses, []);
  assert.equal(w.page.player.querySelector('.ct-overlay'), null);
});

for (const took of [0, ...SLOW_TIMES]) {
  for (const [name, change, from] of [
    ['a seek', { time: 900 }, 900],
    ['a video change', { videoId: B, time: 0 }, 0],
  ]) {
    test(`a failure from before ${name} is not shown and does not delay the new place, later requests of ${took} s`, async () => {
      const w = await open({ origin: ORIGIN.PAUSED, took: (id) => (id === 0 ? DEFAULTS.requestTimeoutSec : took) });
      await w.run(28);
      Object.assign(w.main, change);
      await w.run(11.5);
      assert.deepEqual(w.statuses.filter((error) => error !== null), []);
      const next = w.requests[1];
      assert.equal(next.first, from);
      assert.ok(next.at <= 39, `asked at ${next.at}`);
    });
  }
}

test('a failure shown before a seek goes away with the seek', async () => {
  const w = await open({ origin: ORIGIN.PAUSED, took: 0, answer: throwing });
  await w.run(20);
  assert.ok(w.statuses.at(-1));
  w.main.time = 900;
  await w.run(1);
  assert.equal(w.statuses.at(-1), null);
});

test('a status that arrives after a stop shows nothing, a live mode error is shown', () => {
  const page = openYouTube(A);
  page.send({ type: 'overlay-start', mode: MODE.LIVE, options: OPTIONS });
  page.send({ type: 'status', error: 'whisper-server stopped' });
  assert.equal(page.badge(), '⚠ whisper-server stopped');
  page.send({ type: 'overlay-stop' });
  for (const msg of [{ type: 'status', error: 'late' }, { type: 'scout-ad', ad: true, skippable: true }, { type: 'slow', slow: true }]) page.send(msg);
  assert.equal(page.player.querySelector('.ct-overlay'), null);
});

for (const took of [1, 5]) {
  test(`a lead of 0, a seek and a shadow tab that starts late, requests of ${took} s: coverage grows with few seeks`, async () => {
    const w = await open({ took, pageOptions: { minLeadSec: 0 } });
    w.seekDelay = 1.5;
    await w.run(60);
    const { length } = w.seeks;
    seek(w, SEEK_TO);
    const at = w.pageAt;
    await w.run(120);
    assert.ok(w.seeks.length - length <= 2, `${w.seeks.length - length} seeks`);
    assert.equal(uncoveredSince(w, at + SUBTITLES_BACK_SEC), 0);
    assert.deepEqual(w.toggles.map(({ type }) => type), ['play']);
  });
}

for (const took of SLOW_TIMES) {
  test(`a lead of 0 with slow requests of ${took} s: few seeks, some subtitles, no pause`, async () => {
    const w = await open({ took, pageOptions: { minLeadSec: 0 } });
    w.seekDelay = 1.5;
    await w.run(60);
    seek(w, SEEK_TO);
    const at = w.pageAt;
    await w.run(300);
    assert.ok(w.seeks.length <= FEW_SEEKS, `${w.seeks.length} seeks`);
    assert.ok(uncoveredSince(w, at) < playedSince(w, at) * 0.95, `${uncoveredSince(w, at)} of ${playedSince(w, at)}`);
    assert.deepEqual(w.toggles.map(({ type }) => type), ['play']);
  });
}

test('a shadow tab that needs very long to start is not sought again and again', async () => {
  const w = await open({ took: 2, pageOptions: { minLeadSec: 0 } });
  w.seekDelay = 8;
  await w.run(300);
  assert.ok(w.seeks.length <= 3, `${w.seeks.length} seeks`);
  assert.equal(uncoveredSince(w, w.pageAt - LAST_PART_SEC), 0);
});

test('the shadow tab gets the rate of a video that plays without coverage', async () => {
  const w = await open({ took: 1, rate: 2, pageOptions: { minLeadSec: 0 } });
  w.seekDelay = 1.5;
  await w.run(5);
  assert.equal(w.scout.rate, 2);
  await w.run(60);
  assert.equal(uncoveredSince(w, w.pageAt - 20), 0);
  assert.ok(w.seeks.length <= 2, `${w.seeks.length} seeks`);
});

test('a seek together with a change of rate: the shadow tab gets the rate at once', async () => {
  const w = await open({ origin: ORIGIN.PAUSED, took: 1 });
  await w.run(20);
  Object.assign(w.main, { time: SEEK_TO, rate: 2 });
  await w.run(0.5);
  assert.deepEqual([w.seeks.length, w.scout.rate], [1, 2]);
});

test('a hold does not delay a hidden tab', async () => {
  const { page } = await ranOutPage();
  page.hidden = true;
  page.send({ type: 'cues', videoId: A, cues: [], coverage: [[0, 60]], holdMs: 5000 });
  assert.equal(page.video.paused, false);
});

test('a tab that is hidden during a hold goes on at the next tick', async () => {
  const { page, play } = await ranOutPage();
  page.send({ type: 'cues', videoId: A, cues: [], coverage: [[0, 60]], holdMs: 5000 });
  play(TICK_SEC);
  assert.equal(page.video.paused, true);
  page.hidden = true;
  play(TICK_SEC);
  assert.equal(page.video.paused, false);
});

for (const delay of [0, 1.25, 5]) {
  test(`a video change that YouTube starts ${delay} s later waits for its subtitles, then plays with them`, async () => {
    const w = await open({ took: 3 });
    await w.run(30);
    w.openVideo(B, delay);
    await w.run(delay + 1);
    assert.equal(w.page.video.paused, true);
    assert.ok(w.page.waitingForSubtitles());
    const at = w.pageAt;
    await w.run(60);
    assert.ok(playedSince(w, at) > 0);
    assert.equal(uncoveredSince(w, at), 0);
    assert.ok(w.cues.some(({ videoId }) => videoId === B));
  });
}

test('after a reload that stays paused, the first press on play starts the video for good', async () => {
  const { page, play } = await ranOutPage();
  page.navigate(B);
  page.video.loadNext({ autoplay: false });
  play(3);
  assert.equal(page.video.paused, true);
  page.video.startPlaying();
  play(5);
  assert.equal(page.video.paused, false);
  assert.equal(page.badge(), '');
});

test('a rejected play leaves the video to the user', async () => {
  const { page, cover, play } = await ranOutPage();
  page.video.rejectsPlay = true;
  cover(40);
  await settle();
  play(1);
  assert.equal(page.video.paused, true);
  assert.equal(page.sent.findLast(({ type }) => type === 'main-state').paused, true);
  page.video.rejectsPlay = false;
  play(5);
  assert.equal(page.video.paused, true);
  page.video.startPlaying();
  play(2);
  assert.equal(page.video.paused, false);
});

test('a press on play after a rejected play is never taken for the one of Titl', async () => {
  const { page, cover, play } = await ranOutPage();
  page.video.rejectsPlay = true;
  cover(40);
  await settle();
  page.video.rejectsPlay = false;
  page.send({ type: 'overlay-stop' });
  page.video.startPlaying();
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: OPTIONS });
  await settle();
  play(1);
  assert.equal(page.video.paused, true);
  page.video.startPlaying();
  play(2);
  assert.equal(page.video.paused, false);
  assert.equal(page.badge(), '');
});

test('audio captured before a seek that arrives after it is not taken for the new place', async () => {
  const w = await open({ origin: ORIGIN.PAUSED, took: 1 });
  await w.run(20);
  w.main.time = SEEK_TO;
  const { command } = w.session;
  let late = true;
  w.session.command = (cmd) => {
    const done = command.call(w.session, cmd);
    if (cmd.seek != null && late) {
      late = false;
      const data = Buffer.from(new Int16Array(16000).fill(STALE_LEVEL).buffer).toString('base64');
      w.session.onScoutAudio({ videoId: A, t0: SEEK_TO + 0.8, rate: 1, data });
    }
    return done;
  };
  w.captureOffset = 0.4;
  await w.run(30);
  const at = w.requests.findIndex(({ first }) => first >= SEEK_TO - 1);
  assert.ok(at > 0);
  assert.ok(w.requests.every(({ heard }) => !heard?.has(STALE_SECOND)));
  assert.ok(w.requests[at].heard.has(SEEK_TO + 1));
  assert.ok(w.coverage.some(([start]) => start === SEEK_TO + 0.4), JSON.stringify(w.coverage));
});

test('a missing duration is not taken for the end of the video', async () => {
  const w = await open({ origin: ORIGIN.PAUSED, took: 1, duration: 20 });
  w.session.onScoutState({ ...w.scout });
  await w.run(19);
  w.main.duration = Number.NaN;
  w.scout.ended = true;
  w.scout.paused = true;
  await w.run(10);
  assert.ok(w.coverage.every((range) => range.every(Number.isFinite) && range[1] >= range[0]), JSON.stringify(w.coverage));
});
