import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, loadSettings } from '../src/settings.js';

globalThis.chrome = { storage: { local: { get: async () => stored } } };
let stored = {};

test('Skip ads is on by default', async () => {
  assert.equal(DEFAULTS.skipAds, true);
  stored = {};
  assert.equal((await loadSettings()).skipAds, true);
});

test('a saved choice to keep Skip ads off is respected', async () => {
  stored = { settings: { skipAds: false } };
  assert.equal((await loadSettings()).skipAds, false);
});
