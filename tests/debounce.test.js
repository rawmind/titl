import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { debouncedRunner } from '../src/debounce.js';

test('several quick picks run once', async () => {
  let runs = 0;
  const runner = debouncedRunner(async () => {
    runs += 1;
  }, 20);
  for (let i = 0; i < 5; i += 1) runner.schedule();
  assert.equal(runs, 0);
  await sleep(50);
  assert.equal(runs, 1);
});

test('a pick during a run runs again after it, never at the same time', async () => {
  let active = 0;
  let most = 0;
  let runs = 0;
  const runner = debouncedRunner(async () => {
    active += 1;
    most = Math.max(most, active);
    runs += 1;
    await sleep(40);
    active -= 1;
  }, 5);
  runner.schedule();
  await sleep(15);
  runner.schedule();
  await sleep(120);
  assert.deepEqual({ runs, most }, { runs: 2, most: 1 });
});

test('closing the popup runs a waiting pick at once, and only then', () => {
  let runs = 0;
  const runner = debouncedRunner(async () => {
    runs += 1;
  }, 1000);
  runner.flush();
  assert.equal(runs, 0);
  runner.schedule();
  runner.flush();
  assert.equal(runs, 1);
});

test('closing the popup during a run still runs the waiting pick', async () => {
  for (const queued of [true, false]) {
    let runs = 0;
    const runner = debouncedRunner(async () => {
      runs += 1;
      await sleep(60);
    }, 5);
    runner.schedule();
    await sleep(20);
    runner.schedule();
    if (queued) await sleep(15);
    runner.flush();
    assert.equal(runs, 2, String(queued));
    await sleep(100);
    assert.equal(runs, 2, String(queued));
  }
});
