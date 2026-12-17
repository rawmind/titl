import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { PLAY_REFUSED } from '../src/lookahead.js';

const SCOUT = readFileSync(new URL('../src/scout.js', import.meta.url), 'utf8');
const VIDEO_ID = 'aaaaaaaaaaa';
const SECRET = 'secret details from the browser';
const UNKNOWN_NAME = 'SecurityError';

class FakeVideo extends EventTarget {
  constructor() {
    super();
    this.currentTime = 0;
    this.paused = true;
    this.ended = false;
    this.playbackRate = 1;
    this.refusal = null;
  }

  play() {
    if (this.refusal !== null) return Promise.reject(this.refusal);
    this.paused = false;
    this.dispatchEvent(new Event('playing'));
    return Promise.resolve();
  }

  pause() {
    this.paused = true;
  }

  captureStream() {
    return { getAudioTracks: () => [], getTracks: () => [] };
  }
}

const settle = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

async function openScout() {
  const video = new FakeVideo();
  const player = { classList: { contains: () => false }, querySelector: () => video };
  const sent = [];
  let listener = null;
  const context = {
    window: {},
    location: { href: `https://www.youtube.com/watch?v=${VIDEO_ID}` },
    URL,
    Event,
    document: { querySelector: (selector) => (selector === '#movie_player' ? player : null), querySelectorAll: () => [] },
    chrome: {
      runtime: {
        id: 'titl',
        sendMessage: async (msg) => sent.push(msg),
        onMessage: { addListener: (fn) => (listener = fn) },
      },
    },
    setTimeout: () => 0,
    setInterval: () => 0,
    clearInterval: () => {},
  };
  vm.createContext(context);
  vm.runInContext(SCOUT, context);
  await settle();
  const states = () => sent.filter((msg) => msg.type === 'scout-state');
  return {
    video,
    states,
    play: async () => {
      listener({ type: 'scout-cmd', play: true });
      await settle();
    },
    report: () => {
      video.dispatchEvent(new Event('pause'));
      return states().at(-1);
    },
  };
}

const refusal = (name) => Object.assign(new Error(SECRET), { name });

test('the Titl tab reports why play was refused, by allowed name only, and clears it when it plays', async () => {
  const scout = await openScout();
  assert.equal(scout.report().playRefused, null);
  scout.video.refusal = refusal(PLAY_REFUSED.NOT_ALLOWED);
  await scout.play();
  const blocked = scout.report();
  assert.equal(blocked.playRefused, PLAY_REFUSED.NOT_ALLOWED);
  assert.ok(!JSON.stringify(blocked).includes(SECRET));
  scout.video.refusal = null;
  await scout.play();
  assert.equal(scout.report().playRefused, null);
});

test('an unknown refusal name is sent as other, never with the message', async () => {
  const scout = await openScout();
  scout.video.refusal = refusal(UNKNOWN_NAME);
  await scout.play();
  const state = scout.report();
  assert.equal(state.playRefused, PLAY_REFUSED.OTHER);
  assert.ok(!JSON.stringify(state).includes(SECRET));
  assert.ok(!JSON.stringify(state).includes(UNKNOWN_NAME));
});

test('each allowed refusal name is sent as is', async () => {
  for (const name of [PLAY_REFUSED.NOT_ALLOWED, PLAY_REFUSED.NOT_SUPPORTED, PLAY_REFUSED.ABORT]) {
    const scout = await openScout();
    scout.video.refusal = refusal(name);
    await scout.play();
    assert.equal(scout.report().playRefused, name);
  }
});

test('the video playing on its own, after a click in the Titl tab, clears the refusal', async () => {
  const scout = await openScout();
  scout.video.refusal = refusal(PLAY_REFUSED.NOT_ALLOWED);
  await scout.play();
  scout.video.paused = false;
  scout.video.dispatchEvent(new Event('playing'));
  assert.equal(scout.report().playRefused, null);
});
