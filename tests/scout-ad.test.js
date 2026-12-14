import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HIDE_SCOUT_ATTEMPTS, HIDE_SCOUT_RETRY_MS, LookaheadSession, SCOUT_AD_END_STATES, SCOUT_AD_REFRESH_MS } from '../src/lookahead.js';
import { DEFAULTS } from '../src/settings.js';

const MAIN_TAB = 1;
const sent = [];
const calls = [];
let scoutGroupId = 7;
let groupUpdate = async (groupId, props) => calls.push(['group', groupId, props]);
globalThis.chrome = {
  tabs: {
    sendMessage: async (tabId, msg) => sent.push([tabId, msg]),
    update: async (tabId, props) => calls.push(['tab', tabId, props]),
    get: async (tabId) => ({ id: tabId, groupId: scoutGroupId }),
    remove: async () => {},
    group: async (opts) => {
      calls.push(['new group', opts.tabIds]);
      return 8;
    },
  },
  tabGroups: { TAB_GROUP_ID_NONE: -1, update: (groupId, props) => groupUpdate(groupId, props) },
};

const TUCKED = ['group', 7, { title: 'Titl', color: 'grey', collapsed: true }];
const tick = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });
const adEnds = (session) => {
  for (let i = 0; i < SCOUT_AD_END_STATES; i++) session.onScoutState(scoutState(false));
};
const scoutState = (ad, videoId = 'v') => ({ videoId, time: 1, paused: true, ad, skippable: false, capture: null });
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
  session.videoId = 'v';
  session.scoutTabId = SCOUT_TAB;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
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
  assert.deepEqual(calls.at(-1), TUCKED);
  session.onTabActivated(MAIN_TAB);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(calls.length, 3);
});

const SCOUT = 2;
const OTHER_TAB = 3;
const shownSession = async () => {
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  await session.showScout();
  calls.length = 0;
  return session;
};

test('an ungrouped Titl tab is still opened', async () => {
  calls.length = 0;
  scoutGroupId = -1;
  try {
    const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
    session.videoId = 'v';
    session.scoutTabId = SCOUT;
    session.groupId = 7;
    session.onScoutState({ ...scoutState(true), skippable: true });
    await session.showScout();
    assert.deepEqual(calls, [['tab', SCOUT, { active: true }]]);
    assert.equal(session.scoutShown, true);
  } finally {
    scoutGroupId = 7;
  }
});

test('the Titl tab opens even when expanding its group fails', async () => {
  calls.length = 0;
  groupUpdate = async () => {
    throw new Error('no group');
  };
  try {
    const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
    session.videoId = 'v';
    session.scoutTabId = SCOUT;
    session.groupId = 7;
    session.onScoutState({ ...scoutState(true), skippable: true });
    await session.showScout();
    assert.deepEqual(calls, [['tab', SCOUT, { active: true }]]);
    assert.equal(session.scoutShown, true);
  } finally {
    groupUpdate = async (groupId, props) => calls.push(['group', groupId, props]);
  }
});

test('the start-up focus return does not pull the user out of the opened Titl tab', async () => {
  const session = await shownSession();
  await session.returnFocus();
  assert.deepEqual(calls, []);
});

test('when the ad ends in the opened Titl tab, the video tab comes back', async () => {
  const session = await shownSession();
  session.onScoutState({ ...scoutState(true), skippable: true });
  assert.deepEqual(calls, []);
  for (let i = 1; i < SCOUT_AD_END_STATES; i++) session.onScoutState(scoutState(false));
  assert.deepEqual(calls, []);
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, [['tab', MAIN_TAB, { active: true }], TUCKED]);
});

test('an ad ending while the Titl tab is tucked away leaves the tabs alone', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.focusReturned = true;
  session.onScoutState(scoutState(true));
  adEnds(session);
  await tick();
  assert.deepEqual(calls, []);
});

test('the ad ending after the user left the Titl tab for another tab does not pull them to the video', async () => {
  const session = await shownSession();
  session.onTabActivated(OTHER_TAB);
  adEnds(session);
  assert.deepEqual(
    calls.filter(([kind, tabId]) => kind === 'tab' && tabId === MAIN_TAB),
    [],
  );
});

test('the ad ending while the Titl tab is being opened still brings the video tab back', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  const opening = session.showScout();
  adEnds(session);
  await opening;
  await tick();
  assert.deepEqual(calls.findLast(([kind]) => kind === 'tab'), ['tab', MAIN_TAB, { active: true }]);
  assert.deepEqual(calls.at(-1), TUCKED);
  assert.equal(session.scoutShown, false);
});

test('a click after the ad already ended does not open the Titl tab', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  session.onScoutState(scoutState(false));
  await session.showScout();
  assert.deepEqual(calls, []);
});

test('returning to the video while the Titl tab is being opened leaves it tucked away', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  const opening = session.showScout();
  session.onTabActivated(MAIN_TAB);
  await opening;
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.deepEqual(calls.at(-1), TUCKED);
});

test('switching to a tab in another window leaves the opened Titl tab alone', async () => {
  const session = await shownSession();
  session.windowId = 1;
  session.onTabActivated(OTHER_TAB, 2);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.deepEqual(calls, []);
  assert.equal(session.scoutShown, true);
});

test('leaving the Titl tab for another tab tucks it away', async () => {
  const session = await shownSession();
  session.windowId = 1;
  session.onTabActivated(OTHER_TAB, 1);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  assert.deepEqual(calls, [TUCKED]);
});

test('a failed open of the Titl tab leaves it closed and reports the error', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  const realUpdate = chrome.tabs.update;
  chrome.tabs.update = async () => {
    throw new Error('Tabs cannot be edited right now');
  };
  try {
    await assert.rejects(session.showScout(), /cannot be edited/);
  } finally {
    chrome.tabs.update = realUpdate;
  }
  assert.equal(session.scoutShown, false);
});

test('a one-state gap between ads does not send the user back to the video', async () => {
  const session = await shownSession();
  session.onScoutState(scoutState(false));
  session.onScoutState({ ...scoutState(true), skippable: true });
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(session.scoutShown, true);
});

test('tucking away an ungrouped Titl tab puts it in a new group', async () => {
  const session = await shownSession();
  scoutGroupId = -1;
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
  } finally {
    scoutGroupId = 7;
  }
  assert.deepEqual(calls, [
    ['new group', SCOUT],
    ['group', 8, { title: 'Titl', color: 'grey', collapsed: true }],
  ]);
});

let tuckAttempts = 0;
const failingTuck = (failures) => {
  let left = failures;
  tuckAttempts = 0;
  groupUpdate = async (groupId, props) => {
    if (props.collapsed) tuckAttempts++;
    if (props.collapsed && left-- > 0) throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
    calls.push(['group', groupId, props]);
  };
};
const restoreTuck = () => {
  groupUpdate = async (groupId, props) => calls.push(['group', groupId, props]);
};
const runRetries = async (t, rounds = HIDE_SCOUT_ATTEMPTS * 2) => {
  for (let i = 0; i < rounds; i++) {
    await tick();
    t.mock.timers.tick(HIDE_SCOUT_RETRY_MS);
  }
  await tick();
};

test('a refused tuck-away after clicking back to the video is retried', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(HIDE_SCOUT_ATTEMPTS - 1);
  try {
    session.onTabActivated(MAIN_TAB);
    await runRetries(t);
  } finally {
    restoreTuck();
  }
  assert.deepEqual(calls, [TUCKED]);
  assert.equal(tuckAttempts, HIDE_SCOUT_ATTEMPTS);
});

test('tuck-away retries give up after a few attempts', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(Infinity);
  try {
    session.onTabActivated(MAIN_TAB);
    await runRetries(t);
  } finally {
    restoreTuck();
  }
  assert.deepEqual(calls, []);
  assert.equal(tuckAttempts, HIDE_SCOUT_ATTEMPTS);
});

test('tuck-away retries stop once the Titl tab is opened again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(1);
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
    await session.showScout();
    await runRetries(t);
  } finally {
    restoreTuck();
  }
  assert.equal(tuckAttempts, 1);
  assert.equal(calls.filter(([, , props]) => props?.collapsed === true).length, 0);
});

test('tuck-away retries stop once the session stops', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(1);
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
    session.stop();
    await runRetries(t);
  } finally {
    restoreTuck();
  }
  assert.equal(tuckAttempts, 1);
  assert.deepEqual(calls, []);
});

test('debug info counts ads in the Titl tab, their time and how often the tab was opened', async () => {
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  assert.deepEqual(session.debugInfo().ad, { playing: true, skippable: true, shown: false, noAdStates: 0 });
  await session.showScout();
  assert.equal(session.debugInfo().ad.shown, true);
  now += 7000;
  adEnds(session);
  const info = session.debugInfo();
  assert.equal(info.ads, 1);
  assert.equal(info.adMs, 7000);
  assert.equal(info.scoutOpens, 1);
  assert.deepEqual(info.ad, { playing: false, skippable: false, shown: false, noAdStates: SCOUT_AD_END_STATES });
});

const refuseNextActivation = () => {
  const realUpdate = chrome.tabs.update;
  chrome.tabs.update = async () => {
    chrome.tabs.update = realUpdate;
    throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
  };
};

test('a refused return to the video after the ad is tried again on the next report', async () => {
  const session = await shownSession();
  refuseNextActivation();
  adEnds(session);
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(session.returnPending, true);
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, [['tab', MAIN_TAB, { active: true }], TUCKED]);
  assert.equal(session.scoutShown, false);
  assert.equal(session.returnPending, false);
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, [['tab', MAIN_TAB, { active: true }], TUCKED]);
});

test('a refused return is not retried after the session stops', async () => {
  const session = await shownSession();
  refuseNextActivation();
  adEnds(session);
  session.stop();
  await tick();
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(session.scoutShown, false);
});

test('a tuck-away that ran out of retries is tried again on the next report', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(HIDE_SCOUT_ATTEMPTS);
  try {
    session.onTabActivated(MAIN_TAB);
    await runRetries(t);
    assert.deepEqual(calls, []);
    session.onScoutState(scoutState(false));
    await tick();
  } finally {
    restoreTuck();
  }
  assert.deepEqual(calls, [TUCKED]);
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, [TUCKED]);
});

test('a pending tuck-away is held off while the Titl tab is open again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(HIDE_SCOUT_ATTEMPTS);
  try {
    session.onTabActivated(MAIN_TAB);
    await runRetries(t);
    await session.showScout();
    calls.length = 0;
    session.onScoutState({ ...scoutState(true), skippable: true });
    await tick();
  } finally {
    restoreTuck();
  }
  assert.deepEqual(calls, []);
});

test('a Titl tab that landed in the user\'s own group is moved to a new group, leaving theirs alone', async () => {
  const USER_GROUP = 5;
  const session = await shownSession();
  session.groupId = null;
  scoutGroupId = USER_GROUP;
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
  } finally {
    scoutGroupId = 7;
  }
  assert.deepEqual(calls, [
    ['new group', SCOUT],
    ['group', 8, { title: 'Titl', color: 'grey', collapsed: true }],
  ]);
  assert.equal(session.groupId, 8);
});

test('a Titl tab dragged into another group gets its own group again', async () => {
  const session = await shownSession();
  scoutGroupId = 5;
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
  } finally {
    scoutGroupId = 7;
  }
  assert.deepEqual(calls[0], ['new group', SCOUT]);
  assert.ok(calls.every(([kind, groupId]) => kind !== 'group' || groupId !== 5));
});

test('opening the Titl tab never expands a group Titl did not make', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.onScoutState({ ...scoutState(true), skippable: true });
  scoutGroupId = 5;
  try {
    await session.showScout();
  } finally {
    scoutGroupId = 7;
  }
  assert.deepEqual(calls, [['tab', SCOUT, { active: true }]]);
});

test('Titl\'s own group is reused on the next tuck-away', async () => {
  const session = await shownSession();
  session.groupId = null;
  scoutGroupId = -1;
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
    scoutGroupId = 8;
    await session.showScout();
    session.onTabActivated(MAIN_TAB);
    await tick();
  } finally {
    scoutGroupId = 7;
  }
  assert.equal(calls.filter(([kind]) => kind === 'new group').length, 1);
  assert.deepEqual(calls.at(-1), ['group', 8, { title: 'Titl', color: 'grey', collapsed: true }]);
});

const holdActivation = () => {
  const realUpdate = chrome.tabs.update;
  const held = {};
  chrome.tabs.update = (tabId, props) => {
    chrome.tabs.update = realUpdate;
    return new Promise((resolve, reject) => {
      held.accept = () => {
        calls.push(['tab', tabId, props]);
        resolve();
      };
      held.refuse = () => reject(new Error('Tabs cannot be edited right now (user may be dragging a tab).'));
    });
  };
  return held;
};
const holdNextActivation = () => {
  const held = holdActivation();
  return () => held.refuse();
};

test('switching to another tab while the return to the video is refused leaves the user there', async () => {
  const session = await shownSession();
  session.windowId = 1;
  const refuse = holdNextActivation();
  adEnds(session);
  session.onTabActivated(OTHER_TAB, 1);
  refuse();
  await tick();
  assert.equal(session.returnPending, false);
  assert.deepEqual(calls, [TUCKED]);
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, [TUCKED]);
});

test('switching to another tab after a refused return cancels the retry', async () => {
  const session = await shownSession();
  session.windowId = 1;
  refuseNextActivation();
  adEnds(session);
  await tick();
  session.onTabActivated(OTHER_TAB, 1);
  await tick();
  assert.deepEqual(calls, [TUCKED]);
  session.onScoutState(scoutState(false));
  await tick();
  assert.deepEqual(calls, [TUCKED]);
});

test('reopening the Titl tab after a refused return cancels the retry', async () => {
  const session = await shownSession();
  refuseNextActivation();
  adEnds(session);
  await tick();
  session.onScoutState({ ...scoutState(true), skippable: true });
  await session.showScout();
  assert.equal(session.returnPending, false);
});

test('a tuck-away asked for while one is running gets another pass', async () => {
  const session = await shownSession();
  const realGet = chrome.tabs.get;
  let release;
  chrome.tabs.get = (tabId) => {
    chrome.tabs.get = realGet;
    return new Promise((resolve) => {
      release = () => resolve({ id: tabId, groupId: scoutGroupId });
    });
  };
  session.onTabActivated(MAIN_TAB);
  await tick();
  session.tuckScout();
  release();
  await tick();
  await tick();
  assert.deepEqual(calls, [TUCKED, TUCKED]);
  assert.equal(session.tuckPending, false);
});

test('only one tuck-away runs at a time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(Infinity);
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
    session.tuckScout();
    session.tuckScout();
    await runRetries(t);
  } finally {
    restoreTuck();
  }
  assert.equal(tuckAttempts, HIDE_SCOUT_ATTEMPTS);
});

test('a pending tuck-away is not retried after the session stops', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(HIDE_SCOUT_ATTEMPTS);
  try {
    session.onTabActivated(MAIN_TAB);
    await runRetries(t);
    session.stop();
    session.onScoutState(scoutState(false));
    await tick();
  } finally {
    restoreTuck();
  }
  assert.equal(tuckAttempts, HIDE_SCOUT_ATTEMPTS);
  assert.deepEqual(calls, []);
});

const reopen = async (session) => {
  session.onScoutState({ ...scoutState(true), skippable: true });
  await session.showScout();
};

test('a pending tuck-away waits while a refused return still has the user on the Titl tab', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  failingTuck(1);
  try {
    session.onTabActivated(MAIN_TAB);
    await tick();
    assert.equal(tuckAttempts, 1);
    await reopen(session);
    calls.length = 0;
    refuseNextActivation();
    adEnds(session);
    await tick();
    assert.equal(session.returnPending, true);
    await runRetries(t);
    session.onScoutState({ ...scoutState(true), skippable: true });
    await runRetries(t);
  } finally {
    restoreTuck();
  }
  assert.deepEqual(calls, []);
  assert.equal(tuckAttempts, 1);
});

test('a second return is not started while one is still in flight', async () => {
  const session = await shownSession();
  const held = holdActivation();
  adEnds(session);
  await reopen(session);
  calls.length = 0;
  adEnds(session);
  await tick();
  assert.deepEqual(calls, []);
  held.refuse();
  await tick();
  assert.equal(session.returnPending, true);
});

test('the video tab\'s own activation during a return is not taken as the user leaving next time', async () => {
  const session = await shownSession();
  session.windowId = 1;
  const first = holdActivation();
  adEnds(session);
  session.onTabActivated(MAIN_TAB, 1);
  first.accept();
  await tick();
  await reopen(session);
  calls.length = 0;
  refuseNextActivation();
  adEnds(session);
  await tick();
  assert.equal(session.returnPending, true);
  assert.deepEqual(calls, []);
});

test('a failed open of the Titl tab keeps a refused return pending', async () => {
  const session = await shownSession();
  refuseNextActivation();
  adEnds(session);
  await tick();
  session.onScoutState({ ...scoutState(true), skippable: true });
  const realGet = chrome.tabs.get;
  chrome.tabs.get = async () => {
    chrome.tabs.get = realGet;
    throw new Error('No tab with id: 2.');
  };
  await assert.rejects(session.showScout(), /No tab/);
  assert.equal(session.returnPending, true);
});

test('a tuck-away that succeeds gets fresh retries for a request made meanwhile', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const session = await shownSession();
  let attempts = 0;
  groupUpdate = async (groupId, props) => {
    if (!props.collapsed) return calls.push(['group', groupId, props]);
    attempts++;
    if (attempts === HIDE_SCOUT_ATTEMPTS) {
      session.tuckScout();
      return calls.push(['group', groupId, props]);
    }
    throw new Error('Tabs cannot be edited right now (user may be dragging a tab).');
  };
  try {
    session.onTabActivated(MAIN_TAB);
    await runRetries(t, HIDE_SCOUT_ATTEMPTS * 3);
  } finally {
    restoreTuck();
  }
  assert.equal(attempts, HIDE_SCOUT_ATTEMPTS * 2);
});

test('a refused open after a refused return during it tucks the Titl tab away instead of waiting', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  const realGet = chrome.tabs.get;
  let release;
  chrome.tabs.get = (tabId) => {
    chrome.tabs.get = realGet;
    return new Promise((resolve) => {
      release = () => resolve({ id: tabId, groupId: 7 });
    });
  };
  const opening = session.showScout();
  refuseNextActivation();
  adEnds(session);
  await tick();
  assert.equal(session.returnPending, true);
  refuseNextActivation();
  release();
  await assert.rejects(opening, /cannot be edited/);
  await tick();
  assert.equal(session.returnPending, false);
  assert.deepEqual(calls.at(-1), TUCKED);
  calls.length = 0;
  session.onScoutState({ ...scoutState(true), skippable: true });
  await tick();
  assert.deepEqual(calls, []);
});

test('a refused open before a refused return during it also tucks the Titl tab away', async () => {
  calls.length = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS);
  session.videoId = 'v';
  session.scoutTabId = SCOUT;
  session.groupId = 7;
  session.onScoutState({ ...scoutState(true), skippable: true });
  const open = holdActivation();
  const opening = session.showScout();
  await tick();
  const back = holdActivation();
  adEnds(session);
  await tick();
  open.refuse();
  await assert.rejects(opening, /cannot be edited/);
  back.refuse();
  await tick();
  assert.equal(session.returnPending, false);
  assert.deepEqual(calls.at(-1), TUCKED);
  calls.length = 0;
  session.onScoutState({ ...scoutState(true), skippable: true });
  session.onTabActivated(OTHER_TAB);
  await tick();
  assert.deepEqual(calls, []);
});

test('made subtitles are reported to the background, empty batches are not', () => {
  let made = 0;
  const session = new LookaheadSession(MAIN_TAB, DEFAULTS, { onCues: () => (made += 1) });
  session.videoId = 'v';
  session.emit([], 0, 1);
  session.emit([{ start: 0, end: 1, text: 'a' }], 1, 2);
  assert.equal(made, 1);
});
