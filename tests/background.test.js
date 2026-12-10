import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { RATING_KEY, RATING_MIN_SESSION_MS } from '../src/rating.js';
import { MODE } from '../src/settings.js';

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

test('the uninstall page is set on install, update and browser start', async () => {
  for (const list of [listeners.installed, listeners.startup]) {
    uninstallUrls.length = 0;
    for (const fn of list) await fn({ reason: 'update' });
    assert.deepEqual(uninstallUrls, ['https://example.test/titl/ru/uninstalled/#version=1.2.3&os=win&lang=ru']);
  }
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
