import { test } from 'node:test';
import assert from 'node:assert/strict';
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
