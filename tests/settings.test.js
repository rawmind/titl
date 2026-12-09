import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, MIGRATION, MODE, MIGRATIONS_KEY, loadSettings, migrateSettings, runMigrations } from '../src/settings.js';

let stored = {};
globalThis.chrome = {
  storage: {
    local: {
      get: async (keys) => Object.fromEntries([keys].flat().filter((k) => k in stored).map((k) => [k, stored[k]])),
      set: async (items) => Object.assign(stored, structuredClone(items)),
    },
  },
};

test('Skip ads is on by default', async () => {
  assert.equal(DEFAULTS.skipAds, true);
  stored = {};
  assert.equal((await loadSettings()).skipAds, true);
});

test('a saved choice to keep Skip ads off is respected', async () => {
  stored = { settings: { skipAds: false }, [MIGRATIONS_KEY]: [MIGRATION.SKIP_ADS_ON] };
  assert.equal((await loadSettings()).skipAds, false);
});

test('updating turns Skip ads on once for people who saved it off', async () => {
  stored = { settings: { skipAds: false, mode: MODE.LIVE } };
  await runMigrations();
  assert.equal(stored.settings.skipAds, true);
  assert.equal(stored.settings.mode, MODE.LIVE);
  assert.deepEqual(stored[MIGRATIONS_KEY], [MIGRATION.SKIP_ADS_ON]);
  stored.settings.skipAds = false;
  await runMigrations();
  assert.equal(stored.settings.skipAds, false);
});

test('a fresh install marks the migration done without touching settings', async () => {
  stored = {};
  await runMigrations();
  assert.equal(stored.settings, undefined);
  assert.deepEqual(stored[MIGRATIONS_KEY], Object.values(MIGRATION));
  stored.settings = { skipAds: false };
  await runMigrations();
  assert.equal(stored.settings.skipAds, false);
});

test('updating without saved settings stores nothing but the marker', async () => {
  stored = {};
  await runMigrations();
  assert.equal(stored.settings, undefined);
  assert.equal((await loadSettings()).skipAds, true);
});

test('migrations are pure and idempotent', () => {
  const once = migrateSettings({ skipAds: false }, []);
  assert.deepEqual(migrateSettings(once.settings, once.done), once);
});
