import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIDE_SCOUT_RETRY_MS } from '../src/lookahead.js';

const MAIN = 1;
const SCOUT = 2;
const OTHER = 3;
const GROUP = 7;
const listeners = { message: [], activated: [] };
const areas = { session: {}, local: { settings: { autoStartServer: false } } };
const calls = [];
let scoutGet = async (tabId) => ({ id: tabId, groupId: GROUP });
let groupTab = async () => GROUP;
let refuseTuck = false;
const storage = (name) => ({
  get: async (key) => (typeof key === 'string' ? { [key]: areas[name][key] } : Object.fromEntries(key.map((k) => [k, areas[name][k]]))),
  set: async (items) => Object.assign(areas[name], structuredClone(items)),
});
const event = (list = []) => ({ addListener: (fn) => list.push(fn), removeListener: () => {} });

globalThis.fetch = async () => ({ ok: true });
globalThis.chrome = {
  storage: { session: storage('session'), local: storage('local') },
  runtime: {
    onMessage: event(listeners.message),
    onInstalled: event(),
    onStartup: event(),
    getContexts: async () => [],
    sendMessage: async () => {},
  },
  tabs: {
    onRemoved: event(),
    onActivated: event(listeners.activated),
    onUpdated: event(),
    get: (tabId) => (tabId === SCOUT ? scoutGet(tabId) : Promise.resolve({ id: tabId, windowId: 1, index: 0 })),
    create: async () => ({ id: SCOUT }),
    update: async (tabId, props) => {
      calls.push(['tab', tabId, props]);
    },
    group: () => groupTab(),
    remove: async () => {},
    sendMessage: async (tabId, msg) => (msg.type === 'info' ? { videoId: 'v', time: 0, live: false } : {}),
    query: async () => [],
  },
  tabGroups: {
    TAB_GROUP_ID_NONE: -1,
    query: async () => [],
    update: async (groupId, props) => {
      if (props.collapsed && refuseTuck) throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
      calls.push(['group', groupId, props]);
    },
  },
  offscreen: { closeDocument: async () => {}, createDocument: async () => {} },
  scripting: { executeScript: async () => [], insertCSS: async () => {} },
  tabCapture: { getMediaStreamId: async () => 'id' },
};

const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => {
  const timer = realSetTimeout(fn, ms, ...args);
  if (ms >= 1000) timer.unref();
  return timer;
};
globalThis.self = { addEventListener: () => {} };
await import('../src/background.js');

const send = (msg, fromTab) =>
  new Promise((resolve) => {
    listeners.message[0]({ target: 'background', ...msg }, { tab: fromTab == null ? undefined : { id: fromTab } }, resolve);
  });
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
};
const activate = async (tabId) => {
  for (const fn of listeners.activated) fn({ tabId, windowId: 1 });
  await settle();
};

const started = await send({ type: 'start', tabId: MAIN });
assert.equal(started.ok, true, started.error);
await send({ type: 'scout-state', videoId: 'v', time: 1, paused: true, ad: true, skippable: true, capture: null }, SCOUT);
await send({ type: 'show-scout' }, MAIN);
for (const fn of listeners.activated) fn({ tabId: MAIN, windowId: 1 });
await new Promise((resolve) => {
  setTimeout(resolve, 10);
});

test('only the video tab can open the Titl tab', async () => {
  calls.length = 0;
  for (const from of [SCOUT, OTHER, undefined]) assert.equal((await send({ type: 'show-scout' }, from)).ok, true);
  assert.deepEqual(calls, []);
  assert.equal((await send({ type: 'show-scout' }, MAIN)).ok, true);
  assert.deepEqual(calls, [
    ['group', GROUP, { collapsed: false }],
    ['tab', SCOUT, { active: true }],
  ]);
});

test('switching back to the video tab tucks the opened Titl tab away', async () => {
  await send({ type: 'show-scout' }, MAIN);
  calls.length = 0;
  await activate(SCOUT);
  assert.deepEqual(calls, []);
  await activate(MAIN);
  assert.deepEqual(calls, [['group', GROUP, { title: 'Titl', color: 'grey', collapsed: true }]]);
});

test('a refused tuck-away is retried, and the next show still works', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await send({ type: 'show-scout' }, MAIN);
  calls.length = 0;
  refuseTuck = true;
  try {
    await activate(MAIN);
  } finally {
    refuseTuck = false;
  }
  assert.deepEqual(calls, []);
  t.mock.timers.tick(HIDE_SCOUT_RETRY_MS);
  await settle();
  assert.deepEqual(calls, [['group', GROUP, { title: 'Titl', color: 'grey', collapsed: true }]]);
  await send({ type: 'show-scout' }, MAIN);
  assert.deepEqual(calls.at(-1), ['tab', SCOUT, { active: true }]);
});

test('when the Titl tab is gone, the video tab hears the error', async () => {
  scoutGet = async (tabId) => {
    throw new Error(`No tab with id: ${tabId}.`);
  };
  try {
    const res = await send({ type: 'show-scout' }, MAIN);
    assert.equal(res.ok, false);
    assert.match(res.error, /No tab with id/);
  } finally {
    scoutGet = async (tabId) => ({ id: tabId, groupId: GROUP });
  }
});
