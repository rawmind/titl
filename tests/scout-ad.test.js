import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LookaheadSession, SCOUT_AD_REFRESH_MS } from '../src/lookahead.js';
import { DEFAULTS } from '../src/settings.js';

const MAIN_TAB = 1;
const sent = [];
globalThis.chrome = {
  tabs: {
    sendMessage: async (tabId, msg) => sent.push([tabId, msg]),
    update: async () => {},
    group: async () => 1,
  },
  tabGroups: { update: async () => {} },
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

test('a long ad is reported again every few seconds, with the Skip ads setting', () => {
  sent.length = 0;
  const session = new LookaheadSession(MAIN_TAB, { ...DEFAULTS, skipAds: false });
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
  assert.ok(sent.every(([, msg]) => msg.type !== 'scout-ad' || msg.skipAds === false));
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

test('Skip ad from the main tab presses skip only in the hidden tab, and only during an ad', () => {
  sent.length = 0;
  const SCOUT_TAB = 2;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT_TAB;
  session.skipAd();
  session.onScoutState({ ...scoutState(true), skippable: true });
  session.skipAd();
  const commands = sent.filter(([, msg]) => msg.type === 'scout-cmd');
  assert.deepEqual(commands, [[SCOUT_TAB, { type: 'scout-cmd', skipAd: true }]]);
});

test('after Skip ad the hidden tab state is reported again at once', () => {
  sent.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = 2;
  session.onScoutState({ ...scoutState(true), skippable: true });
  session.skipAd();
  session.onScoutState({ ...scoutState(true), skippable: true });
  assert.equal(adMessages().length, 2);
});
