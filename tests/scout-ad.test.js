import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LookaheadSession } from '../src/lookahead.js';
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

const scoutState = (ad) => ({ videoId: 'v', time: 1, paused: true, ad, capture: null });

test('the main tab hears when an ad starts and ends in the hidden tab, once each', () => {
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  for (const ad of [false, true, true, true, false, false, true]) session.onScoutState(scoutState(ad));
  const adMessages = sent.filter(([, msg]) => msg.type === 'scout-ad').map(([tab, msg]) => [tab, msg.ad]);
  assert.deepEqual(adMessages, [
    [MAIN_TAB, true],
    [MAIN_TAB, false],
    [MAIN_TAB, true],
  ]);
});
