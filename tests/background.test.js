import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RATING_KEY, RATING_MIN_SESSION_MS } from '../src/rating.js';
import { MODE } from '../src/settings.js';

const listeners = { message: [], removed: [], installed: [] };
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
    onStartup: event([]),
    getContexts: async () => [],
    sendMessage: async () => {},
  },
  tabs: {
    onRemoved: event(listeners.removed),
    onUpdated: event([]),
    remove: async (tabId) => {
      if (!openTabs.delete(tabId)) throw new Error(`No tab with id: ${tabId}`);
      for (const fn of listeners.removed) setTimeout(() => fn(tabId));
    },
    sendMessage: async () => {},
    query: async () => [],
  },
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

test('updating the extension turns Skip ads on once', async () => {
  areas.local = { settings: { skipAds: false } };
  for (const fn of listeners.installed) fn({});
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.equal(areas.local.settings.skipAds, true);
});
