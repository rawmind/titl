import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, openLookahead } from './fake-lookahead.js';
import { EVENT, EVENT_SRC } from '../src/events.js';
import { LookaheadSession, NOTICE, NO_AUDIO_LIMIT_MS, PLAY_REFUSED, playRefusedCode } from '../src/lookahead.js';
import { describeEvents, describeLookahead } from '../src/debug.js';
import { ERROR_CODE, SOURCE } from '../src/diagnostics.js';
import { MODE } from '../src/settings.js';

const RUNNING = { status: 'running', mode: MODE.LOOKAHEAD };
const STUCK_SEC = NO_AUDIO_LIMIT_MS / 1000 + 10;
const PLAYS_AGAIN_SEC = 3;
const UNKNOWN_NAME = 'SecurityError';

async function refusing(name) {
  const w = await openLookahead(LookaheadSession, { origin: ORIGIN.WAITS });
  w.scout.paused = true;
  w.plays = false;
  w.refuses = name;
  w.playsSent = 0;
  const { command } = w.session;
  w.session.command = (cmd) => {
    if (cmd.play) w.playsSent++;
    return command.call(w.session, cmd);
  };
  await w.run(STUCK_SEC);
  return w;
}

const refusals = (w) => w.session.log.list().filter((e) => e.type === EVENT.PLAY_REFUSED);
const debugRow = (w) => Object.fromEntries(describeLookahead(RUNNING, w.session.debugInfo()))['scout play refused'];

test('a Titl tab whose play is blocked by autoplay is logged once, gets the autoplay notice and a debug row', async () => {
  const w = await refusing(PLAY_REFUSED.NOT_ALLOWED);
  assert.ok(w.playsSent > 1);
  assert.deepEqual(
    refusals(w).map(({ src, code }) => [src, code]),
    [[EVENT_SRC.SCOUT, PLAY_REFUSED.NOT_ALLOWED]],
  );
  assert.deepEqual(w.errors, [[SOURCE.LOOKAHEAD, ERROR_CODE.SCOUT_PAUSED]]);
  assert.deepEqual(w.notices, [NOTICE.SCOUT_AUTOPLAY_BLOCKED]);
  assert.equal(debugRow(w), PLAY_REFUSED.NOT_ALLOWED);
  const lines = describeEvents(RUNNING, w.session.debugInfo()).map(([, line]) => line);
  assert.ok(
    lines.some((line) => line.endsWith(`scout   play-refused ${PLAY_REFUSED.NOT_ALLOWED}`)),
    lines.join('\n'),
  );
});

test('once the Titl tab plays, the refusal clears and the notice goes away', async () => {
  const w = await refusing(PLAY_REFUSED.NOT_ALLOWED);
  w.plays = true;
  await w.run(PLAYS_AGAIN_SEC);
  assert.equal(w.scout.paused, false);
  assert.equal(w.session.playRefused, null);
  assert.equal(debugRow(w), 'none');
  assert.equal(w.notices.at(-1), null);
  assert.equal(refusals(w).length, 1);
});

test('a refusal with an unknown name is kept as other, with the old notice', async () => {
  const w = await refusing(UNKNOWN_NAME);
  assert.deepEqual(
    refusals(w).map(({ code }) => code),
    [PLAY_REFUSED.OTHER],
  );
  assert.equal(debugRow(w), PLAY_REFUSED.OTHER);
  assert.deepEqual(w.notices, [NOTICE.SCOUT_PAUSED]);
});

for (const name of [PLAY_REFUSED.NOT_SUPPORTED, PLAY_REFUSED.ABORT]) {
  test(`a refusal named ${name} is logged but keeps the old notice`, async () => {
    const w = await refusing(name);
    assert.deepEqual(
      refusals(w).map(({ code }) => code),
      [name],
    );
    assert.deepEqual(w.notices, [NOTICE.SCOUT_PAUSED]);
  });
}

test('a Titl tab that never refused shows none and the old notice', async () => {
  const w = await refusing(null);
  assert.deepEqual(refusals(w), []);
  assert.equal(debugRow(w), 'none');
  assert.deepEqual(w.notices, [NOTICE.SCOUT_PAUSED]);
});

test('refusal codes outside the allow-list become other', () => {
  assert.equal(playRefusedCode(null), null);
  assert.equal(playRefusedCode(undefined), null);
  for (const code of Object.values(PLAY_REFUSED)) assert.equal(playRefusedCode(code), code);
  assert.equal(playRefusedCode(UNKNOWN_NAME), PLAY_REFUSED.OTHER);
  assert.equal(playRefusedCode('play() failed because the user did not interact'), PLAY_REFUSED.OTHER);
});
