import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { RATING_KEY, RATING_MIN_SESSION_MS } from '../src/rating.js';
import { MODE } from '../src/settings.js';
import { MINUTE_MS } from '../src/quality.js';

const listeners = { message: [], removed: [], installed: [], startup: [] };
const uninstallUrls = [];
const openedTabs = [];
const openTabs = new Set();
const areas = { session: {}, local: {} };
const storage = (name) => ({
  get: async (key) => (typeof key === 'string' ? { [key]: areas[name][key] } : Object.fromEntries(key.map((k) => [k, areas[name][k]]))),
  set: async (items) => Object.assign(areas[name], structuredClone(items)),
});
const event = (list) => ({ addListener: (fn) => list.push(fn) });

globalThis.chrome = {
  storage: { session: storage('session'), local: storage('local') },
  runtime: {
    onMessage: event(listeners.message),
    onInstalled: event(listeners.installed),
    onStartup: event(listeners.startup),
    getManifest: () => ({ version: '1.2.3', homepage_url: 'https://example.test/titl/' }),
    getPlatformInfo: async () => ({ os: 'win' }),
    setUninstallURL: async (url) => uninstallUrls.push(url),
    getContexts: async () => [],
    getURL: (path) => `chrome-extension://id/${path}`,
    OnInstalledReason: { INSTALL: 'install', UPDATE: 'update' },
    sendMessage: async () => {},
  },
  tabs: {
    onRemoved: event(listeners.removed),
    onActivated: event([]),
    onUpdated: event([]),
    remove: async (tabId) => {
      if (!openTabs.delete(tabId)) throw new Error(`No tab with id: ${tabId}`);
      for (const fn of listeners.removed) setTimeout(() => fn(tabId));
    },
    sendMessage: async () => {},
    query: async () => [],
    create: async ({ url }) => openedTabs.push(url),
  },
  i18n: { getUILanguage: () => 'ru' },
  tabGroups: { query: async () => [] },
  offscreen: { closeDocument: async () => {}, createDocument: async () => {} },
  scripting: { executeScript: async () => [], insertCSS: async () => {} },
  tabCapture: { getMediaStreamId: async () => 'id' },
};

globalThis.self = { addEventListener: () => {} };
await import('../src/background.js');
const { diagnosticsSettled } = await import('../src/diagnostics.js');
const { HELPER } = await import('../src/helper.js');

const send = (msg) =>
  new Promise((resolve) => {
    listeners.message[0]({ target: 'background', ...msg }, {}, resolve);
  });

async function stopAfter(state, stops = 1) {
  areas.local = {};
  openTabs.add(1).add(2);
  areas.session.state = { tabId: 1, scoutTabId: 2, mode: MODE.LOOKAHEAD, status: 'running', startedAt: Date.now() - RATING_MIN_SESSION_MS * 2, ...state };
  await Promise.all(Array.from({ length: stops }, () => send({ type: 'stop' })));
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  return areas.local[RATING_KEY];
}

test('stopping a lookahead session counts it once, even when closing the scout tab stops again', async () => {
  const rating = await stopAfter({});
  assert.equal(rating.sessions, 1);
  assert.equal(areas.session.state.status, 'idle');
});

test('a session that ended with an error does not count', async () => {
  assert.equal(await stopAfter({ error: 'whisper-server is not running' }), undefined);
});

test('a short session does not count', async () => {
  assert.equal(await stopAfter({ startedAt: Date.now() - 1000 }), undefined);
});

test('several stops at once still count the session once', async () => {
  assert.equal((await stopAfter({}, 3)).sessions, 1);
});

const URL_BASE = 'https://example.test/titl/ru/uninstalled/#version=1.2.3&os=win&lang=ru';

async function uninstallUrlsAfter(fn) {
  await diagnosticsSettled();
  uninstallUrls.length = 0;
  await fn();
  await diagnosticsSettled();
  return uninstallUrls;
}

test('the uninstall page is set on install, update and browser start, starting from what Titl already knows', async () => {
  for (const list of [listeners.installed, listeners.startup]) {
    areas.local = {};
    assert.deepEqual(await uninstallUrlsAfter(async () => { for (const fn of list) await fn({ reason: 'update' }); }), [`${URL_BASE}&since=1.2.3&start=none&error=none`]);
  }
  areas.local = { [RATING_KEY]: { sessions: 7 } };
  assert.deepEqual(await uninstallUrlsAfter(async () => { for (const fn of listeners.startup) await fn(); }), [`${URL_BASE}&since=1.2.3&helper=yes&start=none&error=none`]);
});

function mockHelper(answer) {
  const onMessage = [];
  const onDisconnect = [];
  const asked = [];
  chrome.runtime.connectNative = () => ({
    onMessage: { addListener: (fn) => onMessage.push(fn), removeListener: (fn) => onMessage.splice(onMessage.indexOf(fn), 1) },
    onDisconnect: { addListener: (fn) => onDisconnect.push(fn), removeListener: (fn) => onDisconnect.splice(onDisconnect.indexOf(fn), 1) },
    postMessage: (m) => {
      asked.push(m.cmd);
      queueMicrotask(() => [...onMessage].forEach((fn) => fn(answer(m.cmd))));
    },
  });
  return {
    asked,
    close: () => {
      [...onDisconnect].forEach((fn) => fn());
      delete chrome.runtime.connectNative;
    },
  };
}

test('a helper that answers with a whisper-server crash counts as reached, with the code and exit code only', async () => {
  areas.local = { settings: { autoStartServer: true } };
  areas.session.state = { tabId: null, status: 'idle' };
  globalThis.fetch = async () => {
    throw new Error('down');
  };
  const helper = mockHelper(() => ({ status: 'error', error: 'whisper-server exited (exit code: 0xc0000135); see C:\\Users\\Ana\\titl\\server.log' }));
  const urls = await uninstallUrlsAfter(() => send({ type: 'start', tabId: 1 }));
  assert.equal(urls.at(-1), `${URL_BASE}&since=1.2.3&helper=yes&starts=1&start=whisper-start-failed&error=none&exit=0xc0000135`);
  assert.doesNotMatch(urls.join(' '), /Ana|server\.log|Users/);
  helper.close();
});

test('after the helper starts whisper, its own GPU answer is read over the open connection and wins over the welcome page guess', async () => {
  areas.local = { settings: { autoStartServer: true }, diagnostics: { since: '1.2.3', backend: 'cpu', backendExact: false } };
  areas.session.state = { tabId: null, status: 'idle' };
  const helper = mockHelper((cmd) => (cmd === 'info' ? { status: 'info', gpu: true } : { status: 'ready', port: 12345 }));
  const { sendMessage } = chrome.runtime;
  chrome.runtime.sendMessage = async () => ({ ok: true });
  await uninstallUrlsAfter(() => send({ type: 'start', tabId: 1 }));
  for (let i = 0; i < 50 && !areas.local.diagnostics.backendExact; i++) await diagnosticsSettled().then(() => Promise.resolve());
  assert.deepEqual(helper.asked, ['start', 'info']);
  assert.deepEqual([areas.local.diagnostics.backend, areas.local.diagnostics.backendExact, areas.local.diagnostics.helper], ['gpu', true, 'yes']);
  helper.close();
  chrome.runtime.sendMessage = sendMessage;
});

test('the welcome page check records the helper, its GPU guess, or the kind of failure', async () => {
  areas.local = {};
  await uninstallUrlsAfter(() => send({ type: 'helper-status', state: HELPER.MISSING }));
  assert.equal(areas.local.diagnostics.helper, 'no');
  assert.equal(areas.local.diagnostics.startError, 'helper-missing');
  await uninstallUrlsAfter(() => send({ type: 'helper-status', state: HELPER.BROKEN, error: 'Failed to start native messaging host.' }));
  assert.equal(areas.local.diagnostics.startError, 'helper-launch-failed');
  await uninstallUrlsAfter(() => send({ type: 'helper-status', state: HELPER.CONNECTED, gpu: false }));
  assert.equal(areas.local.diagnostics.helper, 'yes');
  assert.equal(areas.local.diagnostics.backend, 'cpu');
  assert.equal(areas.local.diagnostics.backendExact, false);
  assert.equal(areas.local.diagnostics.startError, 'none');
});

test('subtitles count once per session, at the first caption, and clear the last error; a translation failure lasts for its session', async () => {
  serveWhisper();
  assert.equal(areas.local.settings.autoStartServer, false);
  areas.local.diagnostics = { since: '1.2.3', error: 'whisper-failed', translationError: 'model-api-failed' };
  areas.session.state = { tabId: null, status: 'idle' };
  await send({ type: 'start', tabId: 1 });
  await diagnosticsSettled();
  assert.equal(areas.local.diagnostics.translationError, 'none');
  await send({ type: 'report-error', source: 'translation', message: 'Unable to create translator' });
  await Promise.all([send({ type: 'caption', text: 'a' }), send({ type: 'caption', text: 'b' })]);
  await send({ type: 'restart' });
  await send({ type: 'caption', text: 'c' });
  await diagnosticsSettled();
  assert.equal(areas.local.diagnostics.shown, 1);
  assert.equal(areas.local.diagnostics.starts, 1);
  assert.equal(areas.local.diagnostics.error, 'none');
  assert.equal(areas.local.diagnostics.translationError, 'translator-unavailable');
  assert.equal(areas.local.diagnostics.mode, MODE.LIVE);
});

test('the welcome page opens after a new install, not after an update', async () => {
  for (const [reason, pages] of [['update', []], ['install', ['chrome-extension://id/src/welcome.html']]]) {
    openedTabs.length = 0;
    for (const fn of listeners.installed) await fn({ reason });
    assert.deepEqual(openedTabs, pages, reason);
  }
});

function serveWhisper() {
  areas.local = { settings: { autoStartServer: false } };
  globalThis.fetch = async () => ({});
  const sent = [];
  chrome.runtime.sendMessage = async (msg) => {
    sent.push(msg.type);
    return { ok: true };
  };
  return sent;
}

test('a start that fails ends idle and can be retried', async () => {
  serveWhisper();
  areas.session.state = { tabId: null, status: 'idle' };
  chrome.runtime.sendMessage = async () => ({ ok: false, error: 'no capture' });
  assert.deepEqual(await send({ type: 'start', tabId: 1 }), { ok: false, error: 'no capture' });
  assert.equal(areas.session.state.status, 'idle');
  assert.equal(areas.session.state.tabId, null);
  serveWhisper();
  assert.equal((await send({ type: 'start', tabId: 1 })).ok, true);
  assert.equal(areas.session.state.status, 'running');
});

test('two starts at once start one session', async () => {
  const sent = serveWhisper();
  areas.session.state = { tabId: null, status: 'idle' };
  await Promise.all([send({ type: 'start', tabId: 1 }), send({ type: 'start', tabId: 1 })]);
  assert.deepEqual(sent.filter((type) => type === 'start'), ['start']);
});

test('a restart keeps the session going instead of counting it', async () => {
  serveWhisper();
  const startedAt = Date.now() - RATING_MIN_SESSION_MS * 2;
  areas.session.state = { tabId: 1, scoutTabId: null, mode: MODE.LIVE, status: 'running', startedAt };
  assert.deepEqual(await send({ type: 'restart' }), { ok: true, restarted: true });
  assert.equal(areas.session.state.startedAt, startedAt);
  assert.equal(areas.local[RATING_KEY], undefined);
});

test('a restart during a stop does not start again', async () => {
  serveWhisper();
  areas.session.state = { tabId: 1, scoutTabId: null, mode: MODE.LIVE, status: 'running', startedAt: Date.now() };
  const [, restarted] = await Promise.all([send({ type: 'stop' }), send({ type: 'restart' })]);
  assert.deepEqual(restarted, { ok: true, restarted: false });
  assert.equal(areas.session.state.status, 'idle');
});

test('a stop during a restart stays stopped', async () => {
  serveWhisper();
  areas.session.state = { tabId: 1, scoutTabId: null, mode: MODE.LIVE, status: 'running', startedAt: Date.now() };
  const { sendMessage } = chrome.tabs;
  chrome.tabs.sendMessage = async (_tabId, { type }) => {
    if (type === 'overlay-stop') await sleep(30);
  };
  const restarted = send({ type: 'restart' });
  await sleep(10);
  await send({ type: 'stop' });
  chrome.tabs.sendMessage = sendMessage;
  assert.deepEqual(await restarted, { ok: true, restarted: false });
  assert.equal(areas.session.state.status, 'idle');
});

test('a restart still starts again when stopping it closes the scout tab', async () => {
  serveWhisper();
  openTabs.add(1).add(2);
  areas.session.state = { tabId: 1, scoutTabId: 2, mode: MODE.LOOKAHEAD, status: 'running', startedAt: Date.now() };
  areas.local.settings.mode = MODE.LIVE;
  const { getContexts } = chrome.runtime;
  const { closeDocument } = chrome.offscreen;
  chrome.runtime.getContexts = async () => [{}];
  chrome.offscreen.closeDocument = async () => sleep(30);
  const restarted = await send({ type: 'restart' });
  Object.assign(chrome.runtime, { getContexts });
  Object.assign(chrome.offscreen, { closeDocument });
  assert.deepEqual(restarted, { ok: true, restarted: true });
  assert.equal(areas.session.state.status, 'running');
});

test('a failed start takes its overlay and audio capture down', async () => {
  serveWhisper();
  areas.session.state = { tabId: null, status: 'idle' };
  chrome.runtime.sendMessage = async () => ({ ok: false, error: 'no capture' });
  const { sendMessage } = chrome.tabs;
  const { getContexts } = chrome.runtime;
  const { closeDocument } = chrome.offscreen;
  const toTab = [];
  let closed = 0;
  chrome.tabs.sendMessage = async (tabId, { type }) => {
    toTab.push([tabId, type]);
  };
  chrome.runtime.getContexts = async () => [{}];
  chrome.offscreen.closeDocument = async () => {
    closed += 1;
  };
  await send({ type: 'start', tabId: 7 });
  Object.assign(chrome.tabs, { sendMessage });
  Object.assign(chrome.runtime, { getContexts });
  Object.assign(chrome.offscreen, { closeDocument });
  assert.deepEqual(toTab.at(-1), [7, 'overlay-stop']);
  assert.equal(closed, 1);
});

test('a restart writes the running state once, with the original start time', async () => {
  serveWhisper();
  const startedAt = Date.now() - 1000;
  areas.session.state = { tabId: 1, scoutTabId: null, mode: MODE.LIVE, status: 'running', startedAt };
  const { set } = chrome.storage.session;
  const written = [];
  chrome.storage.session.set = async (items) => {
    if (items.state?.status === 'running') written.push(items.state.startedAt);
    return set(items);
  };
  await send({ type: 'restart' });
  chrome.storage.session.set = set;
  assert.deepEqual(written.filter((at) => at !== null), [startedAt]);
});

test('closing the video tab during a restart stays stopped', async () => {
  serveWhisper();
  areas.session.state = { tabId: 1, scoutTabId: null, mode: MODE.LIVE, status: 'running', startedAt: Date.now() };
  const { sendMessage } = chrome.tabs;
  chrome.tabs.sendMessage = async (_tabId, { type }) => {
    if (type === 'overlay-stop') await sleep(30);
  };
  const { closeDocument } = chrome.offscreen;
  const { getContexts } = chrome.runtime;
  chrome.runtime.getContexts = async () => [{}];
  chrome.offscreen.closeDocument = async () => sleep(30);
  const restarted = send({ type: 'restart' });
  await sleep(10);
  for (const fn of listeners.removed) fn(1);
  assert.deepEqual(await restarted, { ok: true, restarted: false });
  Object.assign(chrome.tabs, { sendMessage });
  Object.assign(chrome.runtime, { getContexts });
  Object.assign(chrome.offscreen, { closeDocument });
  assert.equal(areas.session.state.status, 'idle');
});

test('a start cut off by the worker dying is reset when the worker comes back', async () => {
  areas.session.state = { tabId: null, status: 'starting' };
  await import('../src/background.js?reborn');
  await sleep(10);
  assert.equal(areas.session.state.status, 'idle');
});

test('a lookahead session lost with the worker is stopped and recorded with its own code', async () => {
  areas.local = {};
  areas.session.errors = [];
  areas.session.state = { tabId: 1, scoutTabId: null, mode: MODE.LOOKAHEAD, status: 'running', startedAt: Date.now() };
  await import('../src/background.js?lost-session');
  await sleep(10);
  await diagnosticsSettled();
  assert.equal(areas.session.state.status, 'idle');
  assert.equal(areas.local.diagnostics.error, 'worker-restarted');
  assert.deepEqual(areas.session.errors.map(({ source, message, count }) => [source, message, count]), [['lookahead', 'worker-restarted', 1]]);
});

test('a stop writes the session\'s counters at once, with translation failures, and refreshes the uninstall page', async () => {
  serveWhisper();
  areas.session.state = { tabId: null, status: 'idle' };
  await send({ type: 'start', tabId: 1 });
  await send({ type: 'report-error', source: 'translation', message: 'Unable to create translator' });
  await send({ type: 'report-error', source: 'llm-translate', message: 'HTTP 500' });
  await diagnosticsSettled();
  assert.equal(areas.local.diagnostics.trfail, undefined);
  const urls = await uninstallUrlsAfter(() => send({ type: 'stop' }));
  assert.equal(areas.local.diagnostics.trfail, 2);
  assert.ok(Number.isFinite(areas.local.diagnostics.watchedMs));
  assert.ok(Number.isFinite(areas.local.diagnostics.lastMs));
  assert.match(urls.at(-1), /&watched=0&last=0&trfail=2/);
});

test('the helper\'s hardware answer and the model in use are kept as short codes, never paths or device names', async () => {
  areas.local = { settings: { autoStartServer: true }, diagnostics: { since: '1.2.3' } };
  areas.session.state = { tabId: null, status: 'idle' };
  const info = { status: 'info', gpu: true, ram_gb: 32, cpu_arch: 'x64', cpus: 16, gpu_backend: 'cuda', gpu_vendor: 'nvidia', vram_gb: 12, vram_shared: false, log: 'C:\\Users\\Ana\\titl\\server.log' };
  const helper = mockHelper((cmd) => (cmd === 'info' ? info : { status: 'ready', port: 12345, model: 'C:\\Users\\Ana\\titl\\models\\ggml-large-v3-turbo-q5_0.bin' }));
  const { sendMessage } = chrome.runtime;
  chrome.runtime.sendMessage = async () => ({ ok: true });
  await send({ type: 'start', tabId: 1 });
  for (let i = 0; i < 50 && !areas.local.diagnostics.gpuv; i++) await diagnosticsSettled().then(() => Promise.resolve());
  const { cpu, ram, gpu, gpuv, vram, model } = areas.local.diagnostics;
  assert.deepEqual({ cpu, ram, gpu, gpuv, vram, model }, { cpu: 'x64.16', ram: '32', gpu: 'cuda', gpuv: 'nvidia', vram: '12', model: 'large-v3-turbo' });
  assert.doesNotMatch(JSON.stringify(areas.local.diagnostics), /Ana|Users/);
  helper.close();
  chrome.runtime.sendMessage = sendMessage;
  await send({ type: 'stop' });
});

async function withClock(fn) {
  const realNow = Date.now;
  const clock = { at: realNow() };
  Date.now = () => clock.at;
  try {
    await fn(clock);
  } finally {
    Date.now = realNow;
  }
}

async function freshQualitySession(clock) {
  areas.session.state = { tabId: null, status: 'idle' };
  await send({ type: 'stop' });
  await diagnosticsSettled();
  serveWhisper();
  await send({ type: 'start', tabId: 1 });
  await diagnosticsSettled();
  return clock.at;
}

const TEN_MINUTES_MS = 10 * MINUTE_MS;
const FIVE_MINUTES_MS = 5 * MINUTE_MS;

async function laterStopCounts(clock) {
  clock.at += FIVE_MINUTES_MS;
  await send({ type: 'stop' });
  await diagnosticsSettled();
  return [areas.local.diagnostics.watchedMs, areas.local.diagnostics.lastMs];
}

test('a viewer stop that joins a restart\'s stop ends the running-time count at once', async () => {
  await withClock(async (clock) => {
    await freshQualitySession(clock);
    clock.at += TEN_MINUTES_MS;
    const { sendMessage } = chrome.tabs;
    chrome.tabs.sendMessage = async (_tabId, { type }) => {
      if (type === 'overlay-stop') await sleep(30);
    };
    const restarted = send({ type: 'restart' });
    await sleep(10);
    await send({ type: 'stop' });
    chrome.tabs.sendMessage = sendMessage;
    assert.deepEqual(await restarted, { ok: true, restarted: false });
    await diagnosticsSettled();
    assert.equal(areas.session.state.status, 'idle');
    assert.deepEqual([areas.local.diagnostics.watchedMs, areas.local.diagnostics.lastMs], [TEN_MINUTES_MS, TEN_MINUTES_MS]);
    assert.deepEqual(await laterStopCounts(clock), [TEN_MINUTES_MS, TEN_MINUTES_MS]);
  });
});

test('a restart whose start fails on its settings ends the running-time count', async () => {
  await withClock(async (clock) => {
    await freshQualitySession(clock);
    clock.at += TEN_MINUTES_MS;
    areas.local.settings.subtitleSize = 1;
    const restarted = await send({ type: 'restart' });
    assert.equal(restarted.ok, false);
    await diagnosticsSettled();
    assert.equal(areas.session.state.status, 'idle');
    assert.deepEqual([areas.local.diagnostics.watchedMs, areas.local.diagnostics.lastMs], [TEN_MINUTES_MS, TEN_MINUTES_MS]);
    assert.deepEqual(await laterStopCounts(clock), [TEN_MINUTES_MS, TEN_MINUTES_MS]);
  });
});

test('a plain restart keeps counting the same session, from its first start', async () => {
  await withClock(async (clock) => {
    await freshQualitySession(clock);
    clock.at += TEN_MINUTES_MS;
    assert.deepEqual(await send({ type: 'restart' }), { ok: true, restarted: true });
    await diagnosticsSettled();
    assert.equal(areas.session.state.status, 'running');
    assert.deepEqual(await laterStopCounts(clock), [TEN_MINUTES_MS + FIVE_MINUTES_MS, TEN_MINUTES_MS + FIVE_MINUTES_MS]);
  });
});

test('a start without the helper removes the model a helper start stored', async () => {
  serveWhisper();
  areas.local.diagnostics = { since: '1.2.3', model: 'large-v3-turbo' };
  areas.session.state = { tabId: null, status: 'idle' };
  await send({ type: 'start', tabId: 1 });
  await diagnosticsSettled();
  assert.equal('model' in areas.local.diagnostics, false);
  await send({ type: 'stop' });
});

test('a later helper answer through the welcome page drops GPU memory it no longer reports', async () => {
  areas.local = { diagnostics: { since: '1.2.3', gpu: 'cuda', gpuv: 'nvidia', vram: '12', ram: '32', cpu: 'x64.16' } };
  await uninstallUrlsAfter(() => send({ type: 'helper-status', state: HELPER.CONNECTED, gpu: true, info: { ram_gb: 32, cpu_arch: 'x64', cpus: 16, gpu_backend: 'vulkan', vram_gb: null } }));
  const { gpu, gpuv, vram, ram, cpu } = areas.local.diagnostics;
  assert.deepEqual({ gpu, gpuv, vram, ram, cpu }, { gpu: 'vulkan', gpuv: undefined, vram: undefined, ram: '32', cpu: 'x64.16' });
  assert.doesNotMatch(uninstallUrls.at(-1), /vram=|gpuv=/);
});
