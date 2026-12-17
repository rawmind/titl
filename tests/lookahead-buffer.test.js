import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, B, ORIGIN, openLookahead } from './fake-lookahead.js';
import { openYouTube } from './fake-youtube.js';
import { BUFFER_PAUSE_MARGIN_SEC, BUFFER_PAUSE_MIN_MS, BUFFER_WINDOWS, LookaheadSession, LookaheadTranscriber } from '../src/lookahead.js';
import { Coverage } from '../src/coverage.js';
import { AUTO, DEFAULTS, MODE } from '../src/settings.js';

const SR = 16000;
const SLOW_TIMES = [16, 25];
const AD_FROM = 20;
const AD_SEC = 120;
const BLOCK_SEC = 1;
const BUFFER_LIMIT_SEC = DEFAULTS.maxWindowSec * BUFFER_WINDOWS + BUFFER_PAUSE_MARGIN_SEC;
const COVERED_FROM = 1399;
const SEEK_BEFORE = 1388.7;
const LINE_SEC = 2;
const SEEK_TO = 1000;
const open = (options) => openLookahead(LookaheadSession, options);
const loud = () => Float32Array.from({ length: SR }, (_, i) => (i % 2 ? 0.3 : -0.3));
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
};

function assertNoFlipping(w) {
  const gaps = w.flips.slice(1).map(({ at }, i) => at - w.flips[i].at);
  assert.ok(gaps.every((gap) => gap >= BUFFER_PAUSE_MIN_MS / 1000), `play and pause ${gaps} s apart`);
}

const wordOf = (number) => [...String(number).padStart(4, '0')].map((digit) => 'bcdfghklmn'[digit].repeat(2)).join('');

function linesOf({ seconds }, id) {
  const segments = [];
  for (let start = 0; start < seconds; start += LINE_SEC) segments.push({ start, end: Math.min(start + LINE_SEC, seconds), text: `${wordOf(id * 100 + start)} ${wordOf(5000 + id * 100 + start)}.` });
  return segments;
}

function assertNoOverlap(cues) {
  const sorted = cues.toSorted((a, b) => a.start - b.start);
  for (const [i, cue] of sorted.slice(1).entries()) assert.ok(cue.start >= sorted[i].end - 1e-6, `${JSON.stringify(sorted[i])} and ${JSON.stringify(cue)}`);
}

for (const origin of [ORIGIN.PAUSED, ORIGIN.WAITS]) {
  for (const took of [1, ...SLOW_TIMES]) {
    for (const adState of [{}, { time: 3, duration: 15 }]) {
      test(`an ad in the origin tab (${origin}, reports ${JSON.stringify(adState)}), requests of ${took} s: transcription goes on up to the maximum lead`, async () => {
        const w = await open({ took, origin });
        w.adState = adState;
        await w.run(AD_FROM);
        const { time } = w.main;
        w.main.ad = true;
        await w.run(AD_SEC);
        const lead = w.coverage[0][1] - time;
        assert.ok(lead >= DEFAULTS.maxLeadSec - 10, `lead ${lead}`);
        assert.ok(lead <= DEFAULTS.maxLeadSec + BUFFER_LIMIT_SEC, `lead ${lead}`);
        assert.ok(w.scout.time - time <= DEFAULTS.maxLeadSec + BUFFER_LIMIT_SEC, `shadow tab at ${w.scout.time}`);
        assert.equal(w.scout.paused, true);
        assert.ok(w.maxBuffered <= BUFFER_LIMIT_SEC + BLOCK_SEC, `buffered ${w.maxBuffered}`);
        assertNoFlipping(w);
        assert.equal(w.seeks.length, 0);
        w.main.ad = false;
        await w.run(60);
        assert.equal(w.coverage.length, 1);
        assert.equal(w.seeks.length, 0);
      });
    }
  }
}

test('during an ad in the origin tab a Titl tab that somebody else paused stays paused', async () => {
  const w = await open({ took: 1 });
  await w.run(5);
  w.main.ad = true;
  await w.run(1);
  w.scout.paused = true;
  await w.run(30);
  assert.equal(w.scout.paused, true);
});

test('an ad before the next video does not start the Titl tab on the old one', async () => {
  const w = await open({ took: 25 });
  await w.run(30);
  assert.equal(w.scout.paused, true);
  Object.assign(w.main, { ad: true, videoId: B });
  await w.run(60);
  assert.ok(w.session.transcriber.buffered() < DEFAULTS.maxWindowSec * BUFFER_WINDOWS);
  assert.deepEqual(w.flips.map(({ paused }) => paused), [true]);
});

for (const took of [1, 5, 16]) {
  for (const back of [SEEK_BEFORE, 1390, 1391.5, 1397.5]) {
    test(`a seek to ${back}, just before covered video, requests of ${took} s: no line twice and none lost`, async () => {
      const w = await open({ took, time: COVERED_FROM, answer: linesOf });
      await w.run(60);
      const before = w.cues.length;
      const [[, end]] = w.coverage;
      w.main.time = back;
      await w.run(80);
      assert.equal(w.coverage.length, 1);
      assert.ok(w.coverage[0][0] <= back + 0.5 && w.coverage[0][1] >= end, JSON.stringify(w.coverage));
      assertNoOverlap(w.cues);
      assert.ok(w.cues.length > before);
      const shown = new Coverage();
      for (const { start, end: to } of w.cues) shown.add(start, to);
      assert.deepEqual(shown.ranges, w.coverage);
    });
  }
}

test('a line that crosses the start or the end of covered video is kept for the part outside', async () => {
  const w = await open();
  await w.run(1);
  const { session } = w;
  session.emit([{ start: 100, end: 110, text: 'old' }], 100, 110, true);
  session.emit(
    [
      { start: 96, end: 99.6, text: 'before' },
      { start: 99.6, end: 100.1, text: 'Yes.' },
      { start: 98, end: 103, text: 'crosses the start' },
      { start: 99.7, end: 103, text: 'same line, timed a little earlier' },
      { start: 103, end: 107, text: 'inside' },
      { start: 108, end: 113, text: 'crosses the end' },
    ],
    96,
    113,
    true,
  );
  await settle();
  assert.deepEqual(w.cues.map(({ text, start, end }) => [text, start, end]), [
    ['old', 100, 110],
    ['before', 96, 99.6],
    ['Yes.', 99.6, 100],
    ['crosses the start', 98, 100],
    ['crosses the end', 110, 113],
  ]);
});

test('a line around transcribed video is kept for its longest part outside, and shown only once', async () => {
  const w = await open();
  await w.run(1);
  const { session } = w;
  session.emit([{ start: 658.72, end: 662.72, text: 'old' }], 658.72, 662.72, true);
  session.emit([{ start: 670, end: 672, text: 'later' }], 670, 672, true);
  session.emit(
    [
      { start: 655.22, end: 663.22, text: 'around the old line' },
      { start: 669.5, end: 675, text: 'around the later line' },
    ],
    655,
    676,
    true,
  );
  await settle();
  assert.deepEqual(w.cues.map(({ text, start, end }) => [text, start, end]), [
    ['old', 658.72, 662.72],
    ['later', 670, 672],
    ['around the old line', 655.22, 658.72],
    ['around the later line', 672, 675],
  ]);
  assertNoOverlap(w.cues);
});

test('lines in a part that was skipped without whisper are kept, also after a video change', async () => {
  const w = await open();
  await w.run(1);
  const { session } = w;
  const line = [{ start: 102, end: 105, text: 'new' }];
  session.emit([], 100, 110, false);
  session.emit(line, 96, 106, true);
  session.emit(line, 96, 106, true);
  Object.assign(w.main, { videoId: B, time: 0 });
  await w.run(1);
  session.emit(line, 96, 106, true);
  await settle();
  assert.deepEqual(w.cues.map(({ videoId }) => videoId), [A, B]);
});

for (const took of [5, 16]) {
  for (const ahead of [12, 14]) {
    test(`a second seek to exactly the same time captures the ${ahead} s skipped there before, requests of ${took} s`, async () => {
      let failed = null;
      const w = await open({
        took: (id, { first }) => {
          if (first >= SEEK_TO) failed ??= id;
          return id === failed ? DEFAULTS.requestTimeoutSec : took;
        },
      });
      await w.run(30);
      w.main.time = SEEK_TO;
      await w.run(30);
      w.main.time = SEEK_TO + ahead;
      for (let i = 0; i < 160 && w.coverage.at(-1)[0] < SEEK_TO; i++) await w.run(0.5);
      assert.equal(w.coverage.at(-1)[0], SEEK_TO + ahead);
      const { length } = w.seeks;
      const asked = w.requests.length;
      w.main.time = SEEK_TO;
      await w.run(1);
      assert.deepEqual(w.seeks.slice(length).map(({ to }) => to), [SEEK_TO]);
      await w.run(60);
      const heard = new Set(w.requests.slice(asked).flatMap((request) => [...(request.heard ?? [])]));
      for (let second = SEEK_TO; second < SEEK_TO + ahead; second++) assert.ok(heard.has(second), `${second} was not sent`);
    });
  }
}

for (const took of [1, 16]) {
  for (const gap of [0.4, 0.6, 0.75, 0.9]) {
    test(`a gap of ${gap} s in the captured audio, requests of ${took} s: ${gap > 0.5 ? 'captured again once' : 'joined as drift'}`, async () => {
      const w = await open({ took, origin: ORIGIN.WAITS });
      await w.run(12);
      const { gen } = w.session.transcriber;
      w.capturedFrom += gap;
      await w.run(100);
      assert.deepEqual(w.seeks.map(({ to }) => to), gap > 0.5 ? [12] : []);
      assert.equal(w.session.transcriber.gen, gen);
      assert.equal(w.coverage.length, 1);
      if (gap > 0.5) assert.ok(w.captured.some(({ t0 }) => t0 === 12));
    });
  }
}

test('a gap of 0.75 s that stays after a second capture is skipped, the audio around it is sent', async () => {
  const w = await open({ took: 1 });
  w.captureOffset = 0.75;
  await w.run(12);
  w.capturedFrom += 0.75;
  await w.run(60);
  assert.deepEqual(w.seeks.map(({ to }) => to), [12]);
  assert.equal(w.coverage.length, 1);
  const heard = new Set(w.requests.flatMap((request) => [...(request.heard ?? [])]));
  for (const { t0 } of w.captured) if (t0 < w.coverage[0][1] - BLOCK_SEC) assert.ok(heard.has(Math.round(t0)), `${t0} was not sent`);
});

for (const [missing, waits] of [[0.4, false], [0.75, true]]) {
  test(`the overlay ${waits ? 'waits for' : 'ignores'} ${missing} s missing before covered video, like the session`, async () => {
    const coverage = new Coverage();
    coverage.add(missing, 40);
    assert.equal(coverage.endAt(0) === null, waits);
    const page = openYouTube(A);
    page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: { ...DEFAULTS } });
    await settle();
    page.send({ type: 'cues', videoId: A, cues: [], coverage: coverage.ranges });
    page.video.startPlaying();
    page.tick();
    assert.equal(page.video.paused, waits);
  });
}

function transcriberWith({ neededFrom, transcribe = async () => ({ segments: [] }) } = {}) {
  const sent = [];
  const emitted = [];
  const asked = [];
  const t = new LookaheadTranscriber(
    { ...DEFAULTS, language: 'en' },
    {
      transcribe: async (samples) => {
        sent.push(samples.length / SR);
        return transcribe(samples);
      },
      onCues: (cues, from, to) => emitted.push([from, to]),
      onError: assert.fail,
      onRequest: (request) => asked.push(request),
      neededFrom,
    },
  );
  return { t, sent, emitted, asked };
}

const fill = (t, from, to, rate = 1) => {
  for (let t0 = from; t0 < to; t0 += rate) t.addAudio({ t0, rate, samples: loud() });
};

async function windowAfterWait({ needed, end }) {
  let release;
  let answered = false;
  const held = new Promise((resolve) => {
    release = resolve;
  });
  const { t, emitted, sent } = transcriberWith({
    neededFrom: () => (answered ? needed : 0),
    transcribe: async () => {
      if (!answered) await held;
      return { segments: [] };
    },
  });
  fill(t, 0, DEFAULTS.lookaheadWindowSec);
  await settle();
  fill(t, DEFAULTS.lookaheadWindowSec, end);
  answered = true;
  release();
  await settle();
  assert.deepEqual([emitted[0], sent[0]], [[0, 8], 8]);
  return emitted[1];
}

test('a window starts at the needed time, without getting shorter', async () => {
  assert.deepEqual(await windowAfterWait({ needed: 14, end: 32 }), [14, 26]);
  assert.deepEqual(await windowAfterWait({ needed: 14, end: 22 }), [10, 22]);
  assert.deepEqual(await windowAfterWait({ needed: 14, end: 18 }), [8, 18]);
  assert.deepEqual(await windowAfterWait({ needed: 8, end: 32 }), [8, 20]);
});

for (const took of [8, 9, 10, 11, 12, ...SLOW_TIMES]) {
  for (const rate of [1, 2]) {
    test(`a window never starts after the end of covered video that a playing video is about to reach, requests of ${took} s, rate ${rate}`, async () => {
      const w = await open({ took, rate, origin: ORIGIN.PAGE });
      await w.run(60);
      w.page.video.currentTime = SEEK_TO;
      w.page.video.fire('seeked');
      await w.run(2);
      w.page.video.startPlaying();
      await w.run(300);
      assert.equal(w.seeks.length, 2);
      assert.equal(w.coverage.length, 2);
    });
  }
}

test('a block that is already buffered is dropped', () => {
  const { t } = transcriberWith({ transcribe: () => new Promise(() => {}) });
  fill(t, 0, 5);
  fill(t, 3, 5);
  assert.equal(t.blocks.length, 5);
  assert.equal(t.buffered(), 5);
  assert.equal(t.end(), 5);
});

test('a block from before the current start restarts the buffer there', async () => {
  const { t, emitted } = transcriberWith();
  fill(t, 100, 105);
  fill(t, 90, 98);
  assert.equal(t.blocks[0].t0, 90);
  await settle();
  assert.deepEqual(emitted, [[90, 98]]);
});

for (const [name, change] of [
  ['a seek', { time: SEEK_TO }],
  ['a video change', { videoId: B, time: 0 }],
]) {
  test(`an answer from before ${name} changes neither the language nor the transcript`, async () => {
    const line = 'These words are the same in both places.';
    const w = await open({ took: (id) => (id === 0 ? 5 : 1), language: AUTO, answer: () => [{ start: 0, end: 6, text: line }] });
    w.spoken = 'serbian';
    await w.run(10);
    assert.equal(w.requests.length, 1);
    Object.assign(w.main, change);
    await w.run(4);
    assert.equal(w.pending.length, 0);
    assert.deepEqual(w.languages, []);
    assert.equal(w.session.transcriber.lock.request, AUTO);
    assert.equal(w.session.transcriber.lock.current, null);
    assert.deepEqual(w.session.transcriber.transcript.tokens, []);
    w.spoken = 'english';
    await w.run(8);
    assert.deepEqual(w.languages, ['en']);
    assert.equal(w.cues[0].text, line);
  });
}

test('only windows of the normal length count for the speed check', async () => {
  const { t, sent, asked } = transcriberWith();
  fill(t, 0, 3);
  t.finish();
  await settle();
  assert.deepEqual([sent, asked.length], [[3], 0]);
  fill(t, 3, 11);
  await settle();
  assert.deepEqual([sent, asked.length], [[3, 8], 1]);
});
