import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LookaheadSession, SCOUT_AD_REFRESH_MS } from '../src/lookahead.js';
import { DEFAULTS } from '../src/settings.js';

const MAIN_TAB = 1;
const sent = [];
const calls = [];
globalThis.chrome = {
  tabs: {
    sendMessage: async (tabId, msg) => sent.push([tabId, msg]),
    update: async (tabId, props) => calls.push(['tab', tabId, props]),
    get: async (tabId) => ({ id: tabId, groupId: 7 }),
    group: async () => 8,
  },
  tabGroups: { TAB_GROUP_ID_NONE: -1, update: async (groupId, props) => calls.push(['group', groupId, props]) },
};

const scoutState = (ad, videoId = 'v') => ({ videoId, time: 1, paused: true, ad, capture: null });
const adMessages = () => sent.filter(([, msg]) => msg.type === 'scout-ad').map(([tab, msg]) => [tab, msg.ad]);
let now = 1_000_000;
Date.now = () => now;

test('the main tab hears when an ad starts and ends in the hidden tab, once each', () => {
  sent.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  for (const ad of [false, true, true, true, false, false, true]) session.onScoutState(scoutState(ad));
  assert.deepEqual(adMessages(), [
    [MAIN_TAB, true],
    [MAIN_TAB, false],
    [MAIN_TAB, true],
  ]);
});

test('an ad on another video in the hidden tab is ignored', () => {
  sent.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.onScoutState(scoutState(true, 'next'));
  assert.deepEqual(adMessages(), []);
});

test('a long ad is reported again every few seconds', () => {
  sent.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.onScoutState(scoutState(true));
  now += SCOUT_AD_REFRESH_MS - 1;
  session.onScoutState(scoutState(true));
  now += 1;
  session.onScoutState(scoutState(true));
  assert.deepEqual(adMessages(), [
    [MAIN_TAB, true],
    [MAIN_TAB, true],
  ]);
});

test('the main tab hears when the ad becomes skippable', () => {
  sent.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.onScoutState(scoutState(true));
  session.onScoutState({ ...scoutState(true), skippable: true });
  const skippable = sent.filter(([, msg]) => msg.type === 'scout-ad').map(([, msg]) => msg.skippable);
  assert.deepEqual(skippable, [false, true]);
});

test('the link opens the Titl tab, and returning to the video tucks it away again', async () => {
  calls.length = 0;
  const SCOUT_TAB = 2;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.scoutTabId = SCOUT_TAB;
  session.onTabActivated(MAIN_TAB);
  assert.deepEqual(calls, []);
  await session.showScout();
  assert.deepEqual(calls, [
    ['group', 7, { collapsed: false }],
    ['tab', SCOUT_TAB, { active: true }],
  ]);
  session.onTabActivated(SCOUT_TAB);
  assert.equal(calls.length, 2);
  session.onTabActivated(MAIN_TAB);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.deepEqual(calls.at(-1), ['group', 8, { title: 'Titl', color: 'grey', collapsed: true }]);
  session.onTabActivated(MAIN_TAB);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(calls.length, 3);
});
