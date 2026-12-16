import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LookaheadSession, NOTICE, NO_AUDIO_LIMIT_MS, NO_SPEECH_LIMIT_SEC, WATCH_GAP_MS } from '../src/lookahead.js';
import { ERROR_CODE, SOURCE } from '../src/diagnostics.js';
import { DEFAULTS } from '../src/settings.js';

const MAIN_TAB = 1;
const SCOUT_TAB = 2;
const A = 'aaaaaaaaaaa';
const B = 'bbbbbbbbbbb';
const SR = 16000;
const STEP_MS = 500;
const LIMIT_SEC = NO_AUDIO_LIMIT_MS / 1000;
const FIVE_MINUTES = 300;
const LOUD = 8000;

let now = 1_000_000;
Date.now = () => now;

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
};

const block = (level) => Buffer.from(Int16Array.from({ length: SR }, (_, i) => (i % 2 ? level : -level)).buffer).toString('base64');
const LOUD_BLOCK = block(LOUD);
const SILENT_BLOCK = block(0);
const answer = (segments) => ({ ok: true, json: async () => ({ language: 'english', segments }) });
const speech = async () => answer([{ start: 0, end: 5, text: 'Hello there.' }]);
const noText = async () => answer([]);

async function open({ whisper = speech, time = 0, duration = 3600 } = {}) {
  const world = {
    reports: true,
    plays: true,
    audio: LOUD_BLOCK,
    whisper,
    main: { videoId: A, time, paused: true, rate: 1, duration, ad: false },
    scout: { videoId: A, time, paused: false, ended: false, rate: 1, ad: false, skippable: false, capture: { error: null } },
    errors: [],
    notices: [],
    statuses: [],
    commands: [],
    requests: 0,
  };
  globalThis.fetch = () => {
    world.requests++;
    return world.whisper();
  };
  globalThis.chrome = {
    tabs: {
      get: async (id) => ({ id, windowId: 1, index: 0, groupId: 7 }),
      create: async () => ({ id: SCOUT_TAB, windowId: 1 }),
      update: async (id, { url }) => {
        if (id !== SCOUT_TAB || !url) return;
        const { searchParams } = new URL(url);
        Object.assign(world.scout, { videoId: searchParams.get('v'), time: Number.parseInt(searchParams.get('t'), 10) });
      },
      remove: async () => {},
      group: async () => 7,
      sendMessage: async (id, msg) => {
        if (id === MAIN_TAB && msg.type === 'notice') world.notices.push(msg.notice);
        if (id === MAIN_TAB && msg.type === 'status') world.statuses.push(msg.error);
        if (id !== SCOUT_TAB) return;
        world.commands.push(msg);
        if (msg.seek != null) world.scout.time = msg.seek;
        if (msg.pause) world.scout.paused = true;
        if (msg.play && world.plays) world.scout.paused = false;
      },
    },
    tabGroups: { update: async () => {} },
  };
  world.session = new LookaheadSession(MAIN_TAB, { ...DEFAULTS, language: 'en' }, { onError: (source, error) => world.errors.push([source, error?.message ?? error]) });
  const { setTimeout: realSetTimeout } = globalThis;
  globalThis.setTimeout = () => 0;
  await world.session.start({ videoId: A, time });
  globalThis.setTimeout = realSetTimeout;

  world.run = async (seconds) => {
    for (let ms = 0; ms < seconds * 1000; ms += STEP_MS) {
      now += STEP_MS;
      const { scout, main, session } = world;
      const playing = !scout.paused && !scout.ad;
      if (playing && world.reports) {
        if (world.audio && ms % 1000 === 0) session.onScoutAudio({ videoId: scout.videoId, t0: scout.time, rate: 1, data: world.audio });
        scout.time += STEP_MS / 1000;
      }
      if (world.reports) session.onScoutState({ ...scout });
      if (!main.paused) main.time += STEP_MS / 1000;
      session.onMainState({ ...main });
      await flush();
    }
  };
  world.notice = () => world.notices.at(-1) ?? null;
  return world;
}

const lookaheadErrors = (code) => [[SOURCE.LOOKAHEAD, code]];
const brokenTab = { reports: false };
const STALLS = [
  ['the Titl tab never reports', (w) => Object.assign(w, brokenTab), ERROR_CODE.SCOUT_NOT_LOADED, NOTICE.SCOUT_NOT_LOADED],
  ['the Titl tab reports but stays paused', (w) => { w.plays = false; w.scout.paused = true; }, ERROR_CODE.SCOUT_PAUSED, NOTICE.SCOUT_PAUSED],
  ['the Titl tab plays but sends no audio', (w) => { w.audio = null; }, ERROR_CODE.SCOUT_NO_AUDIO, NOTICE.SCOUT_NO_AUDIO],
];

for (const [name, breakTab, code, notice] of STALLS) {
  for (const time of [0, 100]) {
    test(`${name} (video at ${time} s): one notice and one report after the limit`, async () => {
      const w = await open({ time });
      breakTab(w);
      if (time) w.scout.time = 0;
      await w.run(LIMIT_SEC - 1);
      assert.deepEqual([w.errors, w.notices], [[], []]);
      await w.run(2);
      assert.deepEqual([w.errors, w.notices], [lookaheadErrors(code), [notice]]);
      await w.run(FIVE_MINUTES);
      assert.deepEqual([w.errors, w.notices], [lookaheadErrors(code), [notice]]);
    });
  }
}

test('a Titl tab stuck on another page is reported even though it is reloaded again and again', async () => {
  const w = await open();
  w.plays = false;
  w.scout.paused = true;
  const { update } = chrome.tabs;
  chrome.tabs.update = async () => {};
  w.scout.videoId = null;
  await w.run(LIMIT_SEC + 1);
  chrome.tabs.update = update;
  assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_PAUSED));
  assert.equal(w.notice(), NOTICE.SCOUT_PAUSED);
});

for (const [name, audio, whisper, code] of [
  ['silent audio', SILENT_BLOCK, speech, ERROR_CODE.AUDIO_SILENT],
  ['whisper answering without text', LOUD_BLOCK, noText, ERROR_CODE.WHISPER_NO_TEXT],
]) {
  test(`${name}: a neutral notice and one report after about 30 s of video`, async () => {
    const w = await open({ whisper });
    w.audio = audio;
    await w.run(NO_SPEECH_LIMIT_SEC - 8);
    assert.deepEqual([w.errors, w.notices], [[], []]);
    await w.run(FIVE_MINUTES);
    assert.deepEqual([w.errors, w.notices], [lookaheadErrors(code), [NOTICE.NO_SPEECH]]);
    assert.equal(w.requests > 0, code === ERROR_CODE.WHISPER_NO_TEXT);
    assert.ok(w.statuses.length > 3);
  });
}

test('silence mixed with whisper answers without text counts as whisper', async () => {
  const w = await open({ whisper: noText });
  await w.run(9);
  w.audio = SILENT_BLOCK;
  await w.run(30);
  assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.WHISPER_NO_TEXT));
});

test('the first cue removes the no-speech notice, and it does not come back in that video', async () => {
  const w = await open();
  w.audio = SILENT_BLOCK;
  w.main.paused = false;
  await w.run(40);
  assert.equal(w.notice(), NOTICE.NO_SPEECH);
  w.audio = LOUD_BLOCK;
  await w.run(20);
  assert.equal(w.notice(), null);
  w.audio = SILENT_BLOCK;
  await w.run(FIVE_MINUTES);
  assert.deepEqual(w.notices, [NOTICE.NO_SPEECH, null]);
  assert.equal(w.errors.length, 1);
});

test('the next video gets its own no-speech check', async () => {
  const w = await open();
  await w.run(20);
  w.audio = SILENT_BLOCK;
  Object.assign(w.main, { videoId: B, time: 0 });
  await w.run(60);
  assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.AUDIO_SILENT));
  Object.assign(w.main, { videoId: A, time: 0 });
  await w.run(1);
  assert.equal(w.notice(), null);
});

for (const tab of ['main', 'scout']) {
  test(`no notice during an ad in the ${tab} tab, and the full limit after it`, async () => {
    const w = await open();
    w.audio = null;
    await w.run(LIMIT_SEC - 2);
    w[tab].ad = true;
    await w.run(FIVE_MINUTES);
    w[tab].ad = false;
    await w.run(LIMIT_SEC - 1);
    assert.deepEqual([w.errors, w.notices], [[], []]);
    await w.run(2);
    assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_NO_AUDIO));
  });

  test(`an ad in the ${tab} tab takes a shown notice away`, async () => {
    const w = await open();
    w.audio = null;
    await w.run(LIMIT_SEC + 1);
    w[tab].ad = true;
    await w.run(1);
    assert.deepEqual(w.notices, [NOTICE.SCOUT_NO_AUDIO, null]);
  });
}

test('a Titl tab that dies during an ad is still reported', async () => {
  const w = await open();
  w.scout.ad = true;
  await w.run(5);
  w.reports = false;
  await w.run(60);
  assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_NOT_LOADED));
});

test('no notice while the Titl tab is paused because it is far ahead', async () => {
  const w = await open();
  await w.run(60);
  assert.equal(w.scout.paused, true);
  await w.run(FIVE_MINUTES);
  assert.deepEqual([w.errors, w.notices], [[], []]);
  w.plays = false;
  w.main.paused = false;
  await w.run(10);
  assert.deepEqual(w.errors, []);
  await w.run(40);
  assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_PAUSED));
});

for (const [name, ended] of [
  ['the Titl tab ended', true],
  ['the Titl tab was paused just before the end', false],
]) {
  test(`no notice once the video is transcribed to its end (${name})`, async () => {
    const w = await open({ duration: 20 });
    w.main.paused = false;
    await w.run(30);
    w.scout.ended = ended;
    w.scout.paused = true;
    w.main.paused = true;
    w.main.time = 0;
    await w.run(FIVE_MINUTES);
    assert.deepEqual([w.errors, w.notices], [[], []]);
  });
}

test('one slow whisper request is not a stall, however long it takes', async () => {
  let finish = null;
  const w = await open({
    whisper: () =>
      new Promise((resolve) => {
        finish = async () => resolve(await speech());
      }),
  });
  await w.run(9);
  assert.equal(w.requests, 1);
  w.audio = null;
  await w.run(FIVE_MINUTES);
  assert.deepEqual([w.errors, w.notices], [[], []]);
  w.whisper = speech;
  await finish();
  await flush();
  await w.run(LIMIT_SEC - 1);
  assert.deepEqual(w.errors, []);
  await w.run(2);
  assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_NO_AUDIO));
});

for (const [name, change] of [
  ['a seek', { time: 900 }],
  ['a video change', { videoId: B, time: 0 }],
]) {
  test(`after ${name} the Titl tab gets its full time again`, async () => {
    const w = await open();
    w.audio = null;
    await w.run(LIMIT_SEC - 1);
    Object.assign(w.main, change);
    await w.run(LIMIT_SEC - 1);
    assert.deepEqual([w.errors, w.notices], [[], []]);
    await w.run(2);
    assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_NO_AUDIO));
  });

  test(`${name} during a stall hides the notice, then shows it again without a second report`, async () => {
    const w = await open();
    w.reports = false;
    await w.run(LIMIT_SEC + 1);
    Object.assign(w.main, change);
    await w.run(1);
    assert.equal(w.notice(), null);
    await w.run(LIMIT_SEC + 1);
    assert.equal(w.notice(), NOTICE.SCOUT_NOT_LOADED);
    assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_NOT_LOADED));
  });
}

test('audio removes the notice, and a second stall after that is reported again', async () => {
  const w = await open();
  w.audio = null;
  await w.run(LIMIT_SEC + 1);
  w.audio = LOUD_BLOCK;
  w.scout.time = 0;
  await w.run(2);
  assert.deepEqual(w.notices, [NOTICE.SCOUT_NO_AUDIO, null]);
  w.audio = null;
  await w.run(LIMIT_SEC + 2);
  assert.deepEqual(w.notices, [NOTICE.SCOUT_NO_AUDIO, null, NOTICE.SCOUT_NO_AUDIO]);
  assert.deepEqual(w.errors, [...lookaheadErrors(ERROR_CODE.SCOUT_NO_AUDIO), ...lookaheadErrors(ERROR_CODE.SCOUT_NO_AUDIO)]);
});

test('a paused Titl tab that starts playing is not reported a second time before its audio arrives', async () => {
  const w = await open();
  w.plays = false;
  w.scout.paused = true;
  await w.run(LIMIT_SEC + 1);
  w.audio = null;
  w.scout.paused = false;
  await w.run(3);
  w.audio = LOUD_BLOCK;
  await w.run(2);
  assert.deepEqual(w.errors, lookaheadErrors(ERROR_CODE.SCOUT_PAUSED));
  assert.equal(w.notice(), null);
});

test('a capture error stays the only report, and the user still gets a notice', async () => {
  const w = await open();
  w.audio = null;
  w.scout.capture = { error: 'NotSupportedError' };
  await w.run(FIVE_MINUTES);
  assert.deepEqual(w.errors, [[SOURCE.SCOUT_CAPTURE, 'NotSupportedError']]);
  assert.deepEqual(w.notices, [NOTICE.SCOUT_NO_AUDIO]);
});

test('waking up after the computer slept is not a stall', async () => {
  const w = await open();
  await w.run(5);
  now += WATCH_GAP_MS * 60;
  w.session.onMainState({ ...w.main });
  assert.deepEqual([w.errors, w.notices], [[], []]);
});

test('a stopped session sends no notice and no report', async () => {
  const w = await open();
  w.reports = false;
  w.session.stop();
  await w.run(FIVE_MINUTES);
  assert.deepEqual([w.errors, w.notices], [[], []]);
});

test('every notice has a message, and only the one about speech has no warning sign', () => {
  const english = JSON.parse(readFileSync(new URL('../_locales/en/messages.json', import.meta.url), 'utf8'));
  for (const key of Object.values(NOTICE)) assert.equal(english[key].message.startsWith('⚠'), key !== NOTICE.NO_SPEECH, key);
});
