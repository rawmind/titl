import { DEFAULTS } from '../src/settings.js';
import { openYouTube } from './fake-youtube.js';

export const MAIN_TAB = 1;
export const SCOUT_TAB = 2;
export const A = 'aaaaaaaaaaa';
export const B = 'bbbbbbbbbbb';
export const STEP_MS = 500;
export const PAGE_TICK_MS = 250;
export const ORIGIN = Object.freeze({ PAUSED: 'paused', PAGE: 'page', WAITS: 'waits' });

const SR = 16000;
const WAV_HEADER_BYTES = 44;
const LEVEL_BASE = 2000;
const LEVEL_STEP = 8;
const HEARD_PER_SEC = 4;
const SEGMENT_SEC = 4;
const SEGMENTS_PER_REQUEST = 100;
const LETTERS = 26;
const FIRST_LETTER = 97;
const TIMEOUT_SEC = DEFAULTS.requestTimeoutSec;

let now = 1_000_000;
Date.now = () => now;

const overTheWire = (msg) => JSON.parse(JSON.stringify(msg));

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
};

const blocks = new Map();

function block(second, silent) {
  const level = silent ? 0 : LEVEL_BASE + Math.round(second) * LEVEL_STEP;
  if (!blocks.has(level)) blocks.set(level, encodeBlock(level));
  return blocks.get(level);
}

function encodeBlock(level) {
  const pcm = new Int16Array(SR).fill(level);
  for (let i = 0; i < SR; i += 2) pcm[i] = -level;
  return Buffer.from(pcm.buffer).toString('base64');
}

async function heard(form) {
  const pcm = new Int16Array((await form.get('file').arrayBuffer()).slice(WAV_HEADER_BYTES));
  const second = (i) => Math.round((Math.abs(pcm[i]) - LEVEL_BASE) / LEVEL_STEP);
  const heardSeconds = new Set();
  for (let i = SR / HEARD_PER_SEC / 2; i < pcm.length; i += SR / HEARD_PER_SEC) {
    if (pcm[i] !== 0) heardSeconds.add(second(i));
  }
  return { seconds: pcm.length / SR, first: second(0), last: second(pcm.length - 1), heard: heardSeconds };
}

function word(n) {
  return [...n.toString(LETTERS)].map((digit) => String.fromCharCode(FIRST_LETTER + Number.parseInt(digit, LETTERS)).repeat(2)).join('');
}

function speech({ seconds }, id) {
  const segments = [];
  for (let start = 0, i = 0; start < seconds; start += SEGMENT_SEC, i++) {
    segments.push({ start, end: Math.min(start + SEGMENT_SEC, seconds), text: `${word(id * SEGMENTS_PER_REQUEST + i)} Line${id}x${start}.` });
  }
  return segments;
}

function fakeChrome(world) {
  return {
    tabs: {
      get: async (id) => ({ id, windowId: 1, index: 0, groupId: 7 }),
      create: async () => ({ id: SCOUT_TAB, windowId: 1 }),
      update: async (id, { url }) => {
        if (id !== SCOUT_TAB || !url) return;
        const { searchParams } = new URL(url);
        const time = Number.parseInt(searchParams.get('t'), 10);
        Object.assign(world.scout, { videoId: searchParams.get('v'), time, paused: false, ended: false });
        world.capturedFrom = time;
      },
      remove: async () => {},
      group: async () => 7,
      sendMessage: async (id, msg) => (id === SCOUT_TAB ? world.obey(overTheWire(msg)) : world.toOrigin(overTheWire(msg))),
    },
    tabGroups: { update: async () => {} },
  };
}

function fakeWorld({ took, origin, time, duration, rate, answer }) {
  const world = {
    took,
    answer,
    plays: true,
    refuses: null,
    stallsAtEnd: false,
    lateAudio: false,
    late: [],
    silent: false,
    skipAudio: 0,
    lost: null,
    seekDelay: 0,
    captureOffset: 0,
    startsAt: null,
    captured: [],
    adState: {},
    spoken: 'english',
    languages: [],
    elapsed: 0,
    main: { videoId: A, time, paused: origin !== ORIGIN.PAGE, seeking: false, rate, duration, ad: false },
    scout: { videoId: A, time, paused: false, ended: false, rate: 1, ad: false, skippable: false, capture: { error: null } },
    capturedFrom: time,
    coverage: [],
    cues: [],
    arrivals: [],
    requests: [],
    pending: [],
    flips: [],
    seeks: [],
    errors: [],
    notices: [],
    statuses: [],
    slow: [],
    maxBuffered: 0,
    played: [],
    toggles: [],
    pageAt: 0,
    pageReports: false,
    reported: 0,
    ignoresSeeks: false,
    ignoredSeeks: [],
    dropCues: 0,
    droppedCues: [],
  };
  world.obey = (msg) => {
    const { scout } = world;
    if (msg.rate) scout.rate = msg.rate;
    if (msg.seek != null && world.ignoresSeeks) world.ignoredSeeks.push({ from: scout.time, to: msg.seek, at: world.elapsed });
    else if (msg.seek != null) {
      world.seeks.push({ from: scout.time, to: msg.seek, at: world.elapsed });
      Object.assign(scout, { time: msg.seek, ended: false });
      world.capturedFrom = msg.seek + world.captureOffset;
      world.startsAt = world.seekDelay > 0 ? world.elapsed + world.seekDelay : null;
    }
    const paused = msg.pause ? true : scout.paused && !(msg.play && world.plays);
    if (msg.play && paused && world.refuses !== null) scout.playRefused = world.refuses;
    if (!paused) scout.playRefused = null;
    if (paused !== scout.paused) world.flips.push({ at: world.elapsed, paused });
    scout.paused = paused;
  };
  world.toOrigin = (msg) => {
    const dropped = msg.type === 'cues' && world.dropCues > 0;
    if (dropped) {
      world.dropCues--;
      world.droppedCues.push({ at: world.elapsed, main: world.main.time });
    } else {
      world.page?.send(msg);
    }
    if (msg.type === 'notice') world.notices.push(msg.notice);
    if (msg.type === 'status') world.statuses.push(msg.error);
    if (msg.type === 'slow') world.slow.push(msg.slow);
    if (msg.type !== 'cues') return;
    world.coverage = msg.coverage.map((range) => [...range]);
    world.cues.push(...msg.cues.map((cue) => ({ ...cue, videoId: msg.videoId, at: world.elapsed })));
    world.arrivals.push({ at: world.elapsed, main: world.main.time, coverage: world.coverage });
  };
  return world;
}

function serveWhisper(world) {
  globalThis.fetch = async (_url, { body }) => {
    const id = world.requests.length;
    const request = { id, at: world.elapsed, videoId: world.scout.videoId };
    world.requests.push(request);
    Object.assign(request, await heard(body));
    const took = typeof world.took === 'function' ? world.took(id, request) : world.took;
    return new Promise((resolve, reject) => {
      const timedOut = took >= TIMEOUT_SEC;
      world.pending.push({
        due: world.elapsed + Math.min(took, TIMEOUT_SEC),
        finish: () => {
          if (timedOut) return reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
          try {
            const segments = world.answer(request, id);
            return resolve({ ok: true, json: async () => ({ language: world.spoken, segments }) });
          } catch (err) {
            return reject(err);
          }
        },
      });
    });
  };
}

function moveScout(world) {
  const { scout, main, session } = world;
  for (const audio of world.late.splice(0)) session.onScoutAudio(audio);
  if (scout.paused || scout.ended || scout.ad) return;
  if (world.startsAt !== null && world.elapsed <= world.startsAt) return;
  scout.time = Math.min(scout.time + (STEP_MS / 1000) * scout.rate, main.duration);
  if (scout.time - world.capturedFrom >= scout.rate - 1e-6) {
    const t0 = world.capturedFrom;
    world.capturedFrom += scout.rate;
    if (world.skipAudio > 0) world.skipAudio--;
    else if (world.lost && t0 >= world.lost[0] && t0 < world.lost[1]) world.lostBlocks = (world.lostBlocks ?? 0) + 1;
    else {
      world.captured.push({ t0, at: world.elapsed });
      const audio = { videoId: scout.videoId, t0, rate: scout.rate, data: block(t0, world.silent) };
      if (world.lateAudio) world.late.push(audio);
      else session.onScoutAudio(audio);
    }
  }
  if (scout.time >= main.duration && !world.stallsAtEnd) Object.assign(scout, { ended: true, paused: true });
}

function movePage(world) {
  const { main, page } = world;
  const { video } = page;
  world.pageAt += PAGE_TICK_MS / 1000;
  if (!video.paused && !video.seeking) {
    const from = video.currentTime;
    const to = Math.min(from + (PAGE_TICK_MS / 1000) * main.rate, main.duration);
    const end = world.coverage.find(([a, b]) => from >= a - 1 && from <= b)?.[1] ?? from;
    world.played.push({ at: world.pageAt, from, to, uncovered: Math.max(0, to - Math.max(from, end)) });
    video.currentTime = to;
    if (to >= main.duration) {
      world.ended = true;
      video.pause();
    }
  }
  page.advance(PAGE_TICK_MS);
  page.tick();
}

function moveMain(world) {
  const { main, page, origin, session } = world;
  if (origin === ORIGIN.PAGE) {
    for (let ms = 0; ms < STEP_MS; ms += PAGE_TICK_MS) movePage(world);
    Object.assign(main, { time: page.video.currentTime, paused: page.video.paused, seeking: page.video.seeking });
  }
  if (origin === ORIGIN.WAITS && !main.ad) {
    const end = world.coverage.find(([a, b]) => main.time >= a - 1 && main.time <= b)?.[1] ?? main.time;
    if (!main.paused || end - main.time >= DEFAULTS.minLeadSec || end >= main.duration - 1) {
      const next = main.time + (STEP_MS / 1000) * main.rate;
      main.paused = next > end;
      if (!main.paused) main.time = next;
    }
  }
  if (world.pageReports && origin === ORIGIN.PAGE) {
    const reports = page.sent.slice(world.reported).filter(({ type }) => type === 'main-state');
    world.reported = page.sent.length;
    for (const report of reports) session.onMainState(overTheWire(report));
    return;
  }
  session.onMainState(overTheWire(main.ad ? { ...main, ...world.adState } : main));
}

async function openPage(world, { pageOptions, translate }) {
  const page = openYouTube(A, { translate });
  Object.assign(page.video, { currentTime: world.main.time, duration: world.main.duration, playbackRate: world.main.rate });
  world.page = page;
  const options = { showEarlySec: 0, minLeadSec: DEFAULTS.minLeadSec, language: 'en', translateTo: '', translationEngine: 'chrome', showOriginal: true, blurTranslation: false, subtitleSize: 100, ...pageOptions };
  for (const type of ['play', 'pause']) page.video.addEventListener(type, () => world.toggles.push({ type, at: world.pageAt, time: page.video.currentTime }));
  page.send({ type: 'overlay-start', mode: 'lookahead', options });
  page.video.startPlaying();
  await flush();
}

export async function openLookahead(LookaheadSession, { took = 1, origin = ORIGIN.PAUSED, time = 0, duration = 3600, rate = 1, answer = speech, pageOptions = {}, translate, language = 'en', pageReports = false, quality } = {}) {
  const world = fakeWorld({ took, origin, time, duration, rate, answer });
  world.pageReports = pageReports;
  world.origin = origin;
  globalThis.chrome = fakeChrome(world);
  serveWhisper(world);
  world.session = new LookaheadSession(MAIN_TAB, { ...DEFAULTS, language, minLeadSec: pageOptions.minLeadSec ?? DEFAULTS.minLeadSec }, {
    onError: (source, error) => world.errors.push([source, error?.message ?? error]),
    onLanguage: (detected) => world.languages.push(detected),
    ...(quality ? { quality } : {}),
  });
  if (origin === ORIGIN.PAGE) await openPage(world, { pageOptions, translate });
  const { setTimeout: realSetTimeout } = globalThis;
  globalThis.setTimeout = () => 0;
  await world.session.start({ videoId: A, time });
  globalThis.setTimeout = realSetTimeout;

  world.seek = (to, takesSec = 0) => world.page.video.seekTo(to, takesSec * 1000);
  world.openVideo = (videoId, autoplayAfterSec) => {
    world.page.navigate(videoId);
    world.main.videoId = videoId;
    world.page.video.loadThenAutoplay(autoplayAfterSec * 1000);
  };

  world.run = async (seconds) => {
    for (let ms = 0; ms < seconds * 1000; ms += STEP_MS) {
      now += STEP_MS;
      world.elapsed += STEP_MS / 1000;
      const due = world.pending.filter((p) => p.due <= world.elapsed);
      world.pending = world.pending.filter((p) => p.due > world.elapsed);
      for (const { finish } of due) finish();
      await flush();
      moveScout(world);
      world.session.onScoutState(overTheWire(world.scout));
      moveMain(world);
      await flush();
      world.maxBuffered = Math.max(world.maxBuffered, world.session.transcriber.buffered());
    }
  };
  return world;
}
