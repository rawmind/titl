import { test } from 'node:test';
import assert from 'node:assert/strict';
import { B as OTHER, ORIGIN, PAGE_TICK_MS, openLookahead } from './fake-lookahead.js';
import { HAVE_METADATA, openYouTube } from './fake-youtube.js';
import { LookaheadSession, NOTICE, RUN_OUT_HOLD_SEC } from '../src/lookahead.js';
import { MODE } from '../src/settings.js';

const A = 'aaaaaaaaaaa';
const TIMES = [1, 5, 10, 14, 16, 18, 25, 29];
const KEEPS_UP = new Set([1, 5]);
const FIVE_MINUTES = 300;
const TICK_SEC = PAGE_TICK_MS / 1000;
const FAILURE_RESUME_SEC = 5;
const MIN_PLAY_SEC = 2;
const END_TOLERANCE_SEC = 1;
const OPTIONS = { showEarlySec: 0, minLeadSec: 3, language: 'en', translateTo: '', translationEngine: 'chrome', showOriginal: true, blurTranslation: false, subtitleSize: 100 };
const LLM = { translateTo: 'de', translationEngine: 'llm' };
const open = (options) => openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, ...options });
const translated = () => Promise.resolve({ ok: true, translation: 'Zeile' });
const throwing = () => {
  throw new TypeError('connection refused');
};
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
};

function cover(page, ...coverage) {
  page.send({ type: 'cues', videoId: A, cues: [], coverage });
}

function play(page, seconds) {
  for (let i = 0; i < seconds / TICK_SEC; i++) {
    if (!page.video.paused) page.video.currentTime += TICK_SEC * page.video.playbackRate;
    page.advance(PAGE_TICK_MS);
    page.tick();
  }
}

async function playing({ coveredTo = 20, time = 10, rate = 1, mode = MODE.LOOKAHEAD, translate, ...options } = {}) {
  const page = openYouTube(A, { translate });
  Object.assign(page.video, { currentTime: time, playbackRate: rate });
  page.send({ type: 'overlay-start', mode, options: { ...OPTIONS, ...options } });
  await settle();
  cover(page, [0, coveredTo + 100]);
  page.video.startPlaying();
  page.tick();
  cover(page, [0, coveredTo]);
  assert.equal(page.video.paused, false);
  return page;
}

async function ranOut(options) {
  const page = await playing(options);
  play(page, 30);
  assert.equal(page.video.paused, true);
  return page;
}

function laterPauses(w) {
  const later = w.toggles.filter(({ time }) => time > TICK_SEC * 2);
  return later.flatMap(({ type, at }, i) => (type === 'pause' ? [{ at, length: (later[i + 1]?.at ?? w.pageAt) - at }] : []));
}

function assertCovered(w, from = TICK_SEC * 2) {
  const lastPart = w.main.duration - END_TOLERANCE_SEC;
  const bad = w.played.filter((p) => p.from >= from && p.from < lastPart && p.uncovered > 0);
  assert.deepEqual(bad, []);
}

function assertCalm(w) {
  const { toggles } = w;
  toggles.slice(2).forEach(({ type, at }, i) => {
    const gap = at - toggles[i + 1].at;
    assert.ok(gap >= (type === 'pause' ? MIN_PLAY_SEC : RUN_OUT_HOLD_SEC), `${type} after ${gap} s at ${at}`);
  });
}

for (const rate of [1, 2]) {
  for (const took of TIMES) {
    test(`requests of ${took} s at rate ${rate}: nothing is played without coverage and the video does not stutter`, async () => {
      const w = await open({ took, rate });
      await w.run(FIVE_MINUTES);
      assertCovered(w);
      assertCalm(w);
      assert.deepEqual([w.coverage.length, w.coverage[0][0], w.seeks.length, w.notices], [1, 0, 0, []]);
      assert.ok(w.main.time > 60 * rate, `reached ${w.main.time}`);
      if (KEEPS_UP.has(took)) assert.deepEqual(laterPauses(w), []);
      else assert.ok(laterPauses(w).length > 0);
    });
  }
}

for (const took of [2, 3, 4, 6, 7, 8]) {
  test(`requests of ${took} s, faster than the video, settle after at most two pauses`, async () => {
    const w = await open({ took });
    await w.run(FIVE_MINUTES);
    assertCovered(w);
    assertCalm(w);
    assert.ok(laterPauses(w).length <= 2, JSON.stringify(laterPauses(w)));
  });
}

for (const minLeadSec of [1, 3, 30]) {
  for (const took of [1, 16]) {
    test(`a lead of ${minLeadSec} s with requests of ${took} s and translation keeps every played moment covered`, async () => {
      const w = await open({ took, rate: 2, pageOptions: { ...LLM, minLeadSec }, translate: translated });
      await w.run(FIVE_MINUTES);
      assertCovered(w);
      assert.ok(w.main.time > 60, `reached ${w.main.time}`);
    });
  }
}

test('a lead of 0 never pauses', async () => {
  const w = await open({ took: 16, pageOptions: { minLeadSec: 0 } });
  await w.run(FIVE_MINUTES);
  assert.deepEqual(w.toggles.map(({ type }) => type), ['play']);
});

for (const minLeadSec of [1, 3, 30]) {
  for (const rate of [1, 2]) {
    test(`a lead of ${minLeadSec} s at rate ${rate}: pauses before the end of the covered part and resumes at the full lead`, async () => {
      const page = await ranOut({ minLeadSec, rate });
      const at = page.video.currentTime;
      assert.ok(at <= 20 && at > 20 - minLeadSec, `paused at ${at}`);
      assert.ok(page.waitingForSubtitles());
      cover(page, [0, at + minLeadSec - 0.1]);
      play(page, 1);
      assert.equal(page.video.paused, true);
      cover(page, [0, at + minLeadSec]);
      assert.equal(page.video.paused, false);
      assert.equal(page.badge(), '');
    });
  }
}

test('live mode does not pause', async () => {
  const page = await playing({ mode: MODE.LIVE });
  play(page, 30);
  assert.equal(page.video.paused, false);
});

for (const [name, set, clear] of [
  ['an ad in the origin tab', (p) => p.player.classList.add('ad-showing'), (p) => p.player.classList.remove('ad-showing')],
  ['seeking', (p) => { p.video.seeking = true; }, (p) => { p.video.seeking = false; }],
  ['loading', (p) => { p.video.readyState = HAVE_METADATA; }, (p) => { p.video.readyState = 4; }],
]) {
  test(`no pause during ${name}, and a pause after it`, async () => {
    const page = await playing();
    set(page);
    play(page, 12);
    assert.equal(page.video.paused, false);
    clear(page);
    page.tick();
    assert.equal(page.video.paused, true);
  });
}

test('an ad in the Titl tab is named with its link during the pause', async () => {
  const page = await ranOut();
  page.send({ type: 'scout-ad', ad: true, skippable: true });
  assert.equal(page.badge(), 'preparingDuringAd');
  assert.equal(page.skipLink().hidden, false);
  page.send({ type: 'scout-ad', ad: false, skippable: false });
  page.send({ type: 'slow', slow: true });
  assert.equal(page.badge(), 'transcriptionSlow');
});

test('an ad in the Titl tab pauses the video only when subtitles run out, and it goes on after the ad', async () => {
  const w = await open({ took: 1 });
  await w.run(30);
  w.scout.ad = true;
  await w.run(40);
  assert.equal(w.page.video.paused, true);
  w.scout.ad = false;
  await w.run(60);
  assertCovered(w);
  assert.equal(w.page.video.paused, false);
});

test('a video paused by the user is not started', async () => {
  const page = await playing();
  page.video.pause();
  cover(page, [0, 600]);
  play(page, 10);
  assert.equal(page.video.paused, true);
});

test('a user who skips the wait and then pauses keeps the video paused', async () => {
  const page = await ranOut();
  page.video.startPlaying();
  play(page, 1);
  page.video.pause();
  cover(page, [0, 600]);
  play(page, 10);
  assert.equal(page.video.paused, true);
});

for (const options of [{}, { ...LLM, translate: translated }]) {
  const name = options.translateTo ? 'with' : 'without';
  test(`${name} translation, pressing play skips the wait until subtitles have caught up`, async () => {
    const page = await ranOut(options);
    page.video.startPlaying();
    page.tick();
    assert.equal(page.video.paused, false);
    play(page, 10);
    const { currentTime } = page.video;
    cover(page, [0, currentTime - 5]);
    play(page, 2);
    assert.equal(page.video.paused, false);
    cover(page, [0, currentTime + 10]);
    play(page, 2);
    assert.equal(page.video.paused, false);
    play(page, 10);
    assert.equal(page.video.paused, true);
  });

  test(`${name} translation, a seek after skipping the wait pauses again`, async () => {
    const page = await ranOut(options);
    page.video.startPlaying();
    play(page, 2);
    page.video.currentTime = 300;
    page.video.fire('seeked');
    assert.equal(page.video.paused, true);
  });

  test(`${name} translation, a video change after skipping the wait pauses again`, async () => {
    const page = await ranOut(options);
    page.video.startPlaying();
    play(page, 2);
    page.navigate(OTHER);
    page.video.loadNext();
    page.tick();
    assert.equal(page.video.paused, true);
  });
}

test('an untranslated line pauses the video before it starts, and play skips only the translation', async () => {
  const page = await playing({ ...LLM, coveredTo: 100 });
  page.send({ type: 'cues', videoId: A, cues: [{ start: 12, end: 14, text: 'line' }], coverage: [[0, 100]] });
  play(page, 5);
  assert.equal(page.video.paused, true);
  assert.ok(page.video.currentTime <= 12);
  page.video.startPlaying();
  play(page, 60);
  assert.equal(page.video.paused, false);
  play(page, 40);
  assert.equal(page.video.paused, true);
});

test('a reload during the pause is not the user pressing play', async () => {
  const page = await ranOut();
  page.video.loadNext();
  cover(page, [300, 400]);
  page.tick();
  assert.equal(page.video.paused, true);
  cover(page, [0, 50]);
  assert.equal(page.video.paused, false);
});

test('a seek into the covered part during the pause resumes without new cues', async () => {
  const page = await ranOut();
  page.video.currentTime = 5;
  page.video.fire('seeked');
  page.tick();
  assert.equal(page.video.paused, false);
});

test('a hold delays only the end of a pause', async () => {
  const page = await ranOut();
  page.send({ type: 'cues', videoId: A, cues: [], coverage: [[0, 40]], holdMs: 2000 });
  play(page, 1.5);
  assert.equal(page.video.paused, true);
  play(page, 0.5);
  assert.equal(page.video.paused, false);
});

const FAILURES = [
  ['an error', { type: 'status', error: 'whisper-server stopped' }, { type: 'status', error: null }, '⚠ whisper-server stopped'],
  ['a stall notice', { type: 'notice', notice: NOTICE.SCOUT_PAUSED }, { type: 'notice', notice: null }, NOTICE.SCOUT_PAUSED],
];

for (const [name, fail, clear, badge] of FAILURES) {
  test(`${name} shown before subtitles run out keeps the video playing; pausing works again as soon as it is cleared`, async () => {
    const page = await playing();
    page.send(fail);
    play(page, 20);
    assert.equal(page.video.paused, false);
    assert.equal(page.badge(), badge);
    page.send(clear);
    play(page, 1);
    assert.equal(page.video.paused, true);
    cover(page, [0, 40]);
    play(page, 5);
    assert.equal(page.video.paused, false);
    play(page, 10);
    assert.equal(page.video.paused, true);
  });

  test(`${name} during the pause is shown and ends the pause after a delay`, async () => {
    const page = await ranOut();
    page.send(fail);
    play(page, FAILURE_RESUME_SEC - 1);
    assert.equal(page.video.paused, true);
    assert.equal(page.badge(), badge);
    play(page, 1);
    assert.equal(page.video.paused, false);
    assert.equal(page.badge(), badge);
    play(page, 10);
    assert.equal(page.video.paused, false);
  });

  test(`${name} cleared during the delay keeps the pause`, async () => {
    const page = await ranOut();
    page.send(fail);
    play(page, FAILURE_RESUME_SEC - 1);
    page.send(clear);
    play(page, FAILURE_RESUME_SEC * 2);
    assert.equal(page.video.paused, true);
  });

  test(`${name} does not end the pause after a seek`, async () => {
    const page = await playing();
    page.video.currentTime = 300;
    page.video.fire('seeked');
    page.send(fail);
    play(page, FAILURE_RESUME_SEC * 4);
    assert.equal(page.video.paused, true);
  });
}

test('"No speech detected yet" is not a failure', async () => {
  const page = await playing();
  page.send({ type: 'notice', notice: NOTICE.NO_SPEECH });
  play(page, 20);
  assert.equal(page.video.paused, true);
  play(page, FAILURE_RESUME_SEC * 2);
  assert.equal(page.video.paused, true);
});

test('a whisper-server that dies before subtitles run out never pauses the video, and pausing returns with it', async () => {
  const w = await open({ took: 1 });
  await w.run(40);
  const { answer } = w;
  w.answer = throwing;
  await w.run(60);
  assert.deepEqual(laterPauses(w), []);
  assert.ok(w.page.badge().startsWith('⚠'));
  Object.assign(w, { answer, took: 1 });
  await w.run(60);
  assert.equal(w.page.badge(), '');
  const back = w.main.time;
  w.took = 29;
  await w.run(FIVE_MINUTES);
  assert.ok(laterPauses(w).length > 0);
  assertCovered(w, back);
});

for (const took of [16, 25]) {
  test(`a whisper-server that dies and comes back with requests of ${took} s: pausing returns and nothing more is uncovered`, async () => {
    const w = await open({ took });
    await w.run(40);
    const { answer } = w;
    w.answer = throwing;
    await w.run(60);
    assert.equal(w.page.video.paused, false);
    assert.ok(w.page.badge().startsWith('⚠'));
    w.answer = answer;
    await w.run(60);
    assert.ok(!w.page.badge().startsWith('⚠'));
    const back = w.main.time;
    await w.run(FIVE_MINUTES);
    assertCovered(w, back);
    assert.ok(laterPauses(w).length > 0);
    assert.ok(w.main.time > back + 60, `from ${back} to ${w.main.time}`);
  });
}

test('a whisper-server that dies during the pause does not freeze the video', async () => {
  const w = await open({ took: 16 });
  while (laterPauses(w).length === 0) await w.run(0.5);
  w.answer = throwing;
  w.took = 0;
  await w.run(30);
  assert.equal(w.page.video.paused, false);
  assert.ok(w.page.badge().startsWith('⚠'));
});

test('everything to the end is covered: no pause there, also when the last range ends slightly early', async () => {
  for (const coveredTo of [600, 599.1]) {
    const page = await playing({ coveredTo, time: 590 });
    play(page, 9.75);
    assert.equal(page.video.paused, false);
  }
});

test('seeking into the last second does not wait', async () => {
  const page = await playing();
  page.video.currentTime = 599.2;
  page.video.fire('seeked');
  page.tick();
  assert.equal(page.video.paused, false);
});

for (const rate of [1, 2]) {
  for (const took of [1, 16, 29]) {
    test(`requests of ${took} s at rate ${rate}: the video always reaches its end`, async () => {
      for (const duration of [53, 53.4, 53.9, 54.5]) {
        const w = await open({ took, rate, duration });
        await w.run(FIVE_MINUTES);
        assert.equal(w.ended, true, `duration ${duration}, stopped at ${w.main.time}`);
      }
    });

    test(`requests of ${took} s at rate ${rate}: a seek into the last seconds reaches the end`, async () => {
      for (const back of [0.5, 1.1, 1.5, 1.9, 4]) {
        const w = await open({ took, rate, duration: 253.4 });
        await w.run(20);
        w.page.video.currentTime = w.main.duration - back;
        w.page.video.fire('seeked');
        await w.run(90);
        assert.equal(w.ended, true, `${back} s before the end`);
      }
    });
  }
}

test('a seek further back after nothing was captured at the end still gets subtitles', async () => {
  const duration = 253.4;
  const w = await open({ rate: 2, duration });
  await w.run(20);
  const { video } = w.page;
  video.currentTime = duration - 1.5;
  video.fire('seeked');
  await w.run(1.5);
  video.currentTime = duration - 15;
  video.fire('seeked');
  await w.run(60);
  assert.equal(w.ended, true);
  assert.ok(w.cues.some(({ start }) => start >= duration - 16 && start < duration - 10), JSON.stringify(w.coverage));
});

for (const [took, seconds] of [[1, 120], [5, 120], [16, 300], [25, 400]]) {
  test(`a part the Titl tab can never capture does not stop the video for good, requests of ${took} s`, async () => {
    const w = await open({ took });
    w.lost = [40, 45];
    await w.run(seconds);
    assert.ok(w.lostBlocks > 5);
    assert.ok(w.main.time > 60, `stopped at ${w.main.time}`);
  });
}
