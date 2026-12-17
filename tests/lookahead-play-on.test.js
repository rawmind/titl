import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, openLookahead } from './fake-lookahead.js';
import { LookaheadSession } from '../src/lookahead.js';
import { EVENT } from '../src/events.js';

const STARTED_AT_SEC = 703;
const PLAYED_SEC = 40;
const PRESS_AFTER_SEC = 0.5;
const WATCHED_SEC = 30;
const TOOK_SEC = 1.2;
const SEEKS_BACK_SEC = [3, 8];

for (const back of SEEKS_BACK_SEC) {
  test(`play pressed ${back} s before subtitles that reach far ahead: one seek of the Titl tab, to their end`, async () => {
    const w = await openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, time: STARTED_AT_SEC, took: TOOK_SEC });
    await w.run(PLAYED_SEC);
    w.seek(STARTED_AT_SEC - back);
    await w.run(PRESS_AFTER_SEC);
    const [[start, end]] = w.coverage;
    assert.ok(start > w.main.time + 1);
    assert.ok(end > w.main.time + w.session.playOnLeadSec());
    const before = w.seeks.length;
    const pressedAt = w.session.log.list().at(-1).at;
    w.page.video.startPlaying();
    await w.run(WATCHED_SEC);
    assert.deepEqual(w.seeks.slice(before).map(({ to }) => to), [end]);
    const playOn = w.session.log.list().filter((e) => e.type === EVENT.PLAY_ON && e.at >= pressedAt);
    assert.deepEqual(playOn.map(({ to }) => to), [end]);
    assert.equal(w.session.uselessJumps, 0);
    assert.ok(w.coverage[0][1] > end + WATCHED_SEC / 2);
  });
}
