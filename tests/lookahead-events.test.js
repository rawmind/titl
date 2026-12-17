import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, B, ORIGIN, openLookahead } from './fake-lookahead.js';
import { openYouTube } from './fake-youtube.js';
import { EVENT, EVENTS_SHOWN, EVENT_LOG_SIZE, EVENT_SRC, Episode, EventLog, WAIT_END, WATCH_REARM_MS } from '../src/events.js';
import { LookaheadSession, STUCK_WAIT_MS, WATCH_CODES } from '../src/lookahead.js';
import { describeEvent, describeEvents, eventsJson, formatDebugInfo } from '../src/debug.js';
import { ERROR_CODE, SOURCE, changes, diagnosticParams, errorCode, mergeDiagnostics } from '../src/diagnostics.js';
import { MODE } from '../src/settings.js';

const RUNNING = { status: 'running', mode: MODE.LOOKAHEAD };
const DURATION_SEC = 600;
const NEAR_END_SEC = 597.5;
const MID_SEC = 300;
const STARTED_AT = 1000;
const LOADING_SEC = 11;

const watches = (w) => w.errors.filter(([, code]) => WATCH_CODES.includes(code));
const fired = (w, code) => watches(w).filter(([, c]) => c === code).length;

function inOrder(events, steps) {
  let step = 0;
  for (const e of events) {
    if (step < steps.length && e.src === steps[step][0] && e.type === steps[step][1]) step++;
  }
  return step === steps.length ? null : `${steps[step].join(' ')} missing`;
}

async function playing(options = {}) {
  const w = await openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, duration: DURATION_SEC, took: 2, pageReports: true, ...options });
  await w.run(20);
  return w;
}

test('the event log keeps only the newest events, oldest first, with times since the session started', () => {
  const log = new EventLog(STARTED_AT, 3);
  for (let i = 0; i < 10; i++) log.add(EVENT_SRC.SESSION, EVENT.CMD_SEEK, { to: i }, STARTED_AT + i * 100);
  assert.deepEqual(log.list(), [7, 8, 9].map((i) => ({ at: i * 100, src: EVENT_SRC.SESSION, type: EVENT.CMD_SEEK, to: i })));
  assert.ok(log.items.length < 6);
  log.clear(STARTED_AT + 5000);
  assert.deepEqual(log.list(), []);
  log.add(EVENT_SRC.SESSION, EVENT.CMD_PLAY, {}, STARTED_AT + 5250);
  assert.deepEqual(log.list(), [{ at: 250, src: EVENT_SRC.SESSION, type: EVENT.CMD_PLAY }]);
  assert.equal(new EventLog().size, EVENT_LOG_SIZE);
});

test('page events move to the session clock by the time between the page event and its report', () => {
  const log = new EventLog(STARTED_AT);
  log.add(EVENT_SRC.SESSION, EVENT.CMD_SEEK, { to: 10 }, STARTED_AT + 1200);
  const pageClock = 50_000;
  log.addPage(
    [
      { at: pageClock - 400, type: EVENT.SEEKED, time: 10, paused: true, rate: 1 },
      { at: pageClock - 100, type: EVENT.WAIT_END, time: 10, why: WAIT_END.USER },
    ],
    pageClock,
    STARTED_AT + 1500,
  );
  assert.deepEqual(log.list(), [
    { at: 1100, src: EVENT_SRC.PAGE, type: EVENT.SEEKED, time: 10, paused: true, rate: 1 },
    { at: 1200, src: EVENT_SRC.SESSION, type: EVENT.CMD_SEEK, to: 10 },
    { at: 1400, src: EVENT_SRC.PAGE, type: EVENT.WAIT_END, time: 10, why: WAIT_END.USER },
  ]);
});

test('page events keep only known types and number, boolean or known enum fields', () => {
  const log = new EventLog(STARTED_AT);
  log.addPage(
    [
      { at: 10, type: EVENT.PRESS, key: 'k', target: 'BUTTON' },
      { at: 20, type: 'secret-type', time: 1 },
      { at: 30, type: EVENT.CUES, time: 1, coveredTo: 5, holdMs: 0, text: 'Hello there', videoId: A, url: 'https://www.youtube.com/watch?v=x' },
      { at: 'soon', type: EVENT.PLAY },
      { at: 40, type: EVENT.WAIT_END, why: 'because' },
    ],
    40,
    STARTED_AT + 40,
  );
  assert.deepEqual(log.list(), [
    { at: 10, src: EVENT_SRC.PAGE, type: EVENT.PRESS },
    { at: 30, src: EVENT_SRC.PAGE, type: EVENT.CUES, time: 1, coveredTo: 5, holdMs: 0 },
    { at: 40, src: EVENT_SRC.PAGE, type: EVENT.WAIT_END },
  ]);
  log.addPage('nothing', 40);
  log.addPage([], undefined);
  assert.equal(log.list().length, 3);
});

const PAGE_OPTIONS = { showEarlySec: 0, minLeadSec: 5, language: 'en', translateTo: '', translationEngine: 'chrome', showOriginal: true, blurTranslation: false, subtitleSize: 100 };
const REPORT_MS = 500;

function pageReport(page) {
  page.advance(REPORT_MS);
  page.tick();
  return JSON.parse(JSON.stringify(page.sent.findLast(({ type }) => type === 'main-state')));
}

test('the page sends its new events once, with its send time and no key or target details', async () => {
  const page = openYouTube(A);
  page.video.duration = DURATION_SEC;
  page.send({ type: 'overlay-start', mode: MODE.LOOKAHEAD, options: PAGE_OPTIONS });
  page.send({ type: 'cues', videoId: A, cues: [{ start: 0, end: 2, text: 'Hello there' }], coverage: [[0, 60]] });
  page.video.startPlaying();
  page.tick();
  page.key('k');
  page.video.seekTo(MID_SEC);
  const first = pageReport(page);
  assert.equal(first.sentAt, Date.now() + REPORT_MS);
  const reports = JSON.parse(JSON.stringify(page.sent.filter(({ type }) => type === 'main-state')));
  assert.equal(reports.length, 2);
  const sent = reports.flatMap(({ events }) => events);
  assert.deepEqual(sent.map(({ type }) => type), [EVENT.CUES, EVENT.PRESS, EVENT.PRESS, EVENT.SEEKING, EVENT.SEEKED, EVENT.WAIT_START, EVENT.PAUSE]);
  assert.deepEqual(sent[0], { at: sent[0].at, type: EVENT.CUES, time: 0, coveredTo: 60, holdMs: 0 });
  assert.deepEqual(sent.find(({ type }) => type === EVENT.SEEKED), { at: sent[0].at, type: EVENT.SEEKED, time: MID_SEC, paused: false, rate: 1 });
  for (const event of sent) {
    assert.ok(Number.isFinite(event.at));
    for (const value of Object.values(event)) assert.ok(typeof value === 'number' || typeof value === 'boolean' || Object.values(EVENT).includes(value), String(value));
  }
  assert.doesNotMatch(JSON.stringify(sent), /Hello|"k"|BODY|youtube/);
  page.send({ type: 'cues', videoId: A, cues: [], coverage: [[0, 60], [MID_SEC, MID_SEC + 20]], holdMs: 2000 });
  const second = pageReport(page);
  assert.deepEqual(second.events.map(({ type }) => type), [EVENT.CUES, EVENT.HOLD]);
  page.advance(2000);
  page.tick();
  const third = JSON.parse(JSON.stringify(page.sent.findLast(({ type }) => type === 'main-state')));
  assert.deepEqual(third.events.map(({ type, why }) => [type, why ?? null]), [[EVENT.WAIT_END, WAIT_END.LEAD], [EVENT.RESUME, null], [EVENT.PLAY, null]]);
  assert.deepEqual(pageReport(page).events, []);
});

test('an episode fires once and again only after it was clear for a while', () => {
  const episode = new Episode();
  assert.equal(episode.update(true, 0), true);
  assert.equal(episode.update(true, 1000), false);
  assert.equal(episode.update(false, 2000), false);
  assert.equal(episode.update(true, 3000), false);
  assert.equal(episode.update(false, 4000), false);
  assert.equal(episode.update(false, 4000 + WATCH_REARM_MS), false);
  assert.equal(episode.update(true, 5000 + WATCH_REARM_MS), true);
});

test('a click near the end shows the page seek, the command to the Titl tab and its jump, in that order', async () => {
  const w = await playing();
  w.seek(NEAR_END_SEC);
  await w.run(15);
  const problem = inOrder(w.session.log.list(), [
    [EVENT_SRC.PAGE, EVENT.SEEKING],
    [EVENT_SRC.PAGE, EVENT.SEEKED],
    [EVENT_SRC.PAGE, EVENT.WAIT_START],
    [EVENT_SRC.PAGE, EVENT.PAUSE],
    [EVENT_SRC.SESSION, EVENT.CMD_SEEK],
    [EVENT_SRC.SCOUT, EVENT.SCOUT_JUMP],
    [EVENT_SRC.SESSION, EVENT.ENDED_SEEN],
    [EVENT_SRC.SCOUT, EVENT.SCOUT_ENDED],
    [EVENT_SRC.SESSION, EVENT.REQUEST],
    [EVENT_SRC.PAGE, EVENT.CUES],
    [EVENT_SRC.PAGE, EVENT.WAIT_END],
    [EVENT_SRC.PAGE, EVENT.RESUME],
    [EVENT_SRC.PAGE, EVENT.PLAY],
    [EVENT_SRC.SESSION, EVENT.COVERAGE],
    [EVENT_SRC.PAGE, EVENT.PAUSE],
  ]);
  assert.equal(problem, null);
  const seek = w.session.log.list().find((e) => e.type === EVENT.CMD_SEEK && e.at > 20_000);
  assert.equal(seek.to, NEAR_END_SEC);
  const jump = w.session.log.list().find((e) => e.type === EVENT.SCOUT_JUMP && e.at >= seek.at);
  assert.ok(Math.abs(jump.to - NEAR_END_SEC) <= 1);
  assert.ok(w.ended);
  assert.deepEqual(watches(w), []);
});

test('whisper requests, answers and failures are in the log with their windows', async () => {
  let calls = 0;
  const w = await openLookahead(LookaheadSession, { took: () => (calls++ === 1 ? 60 : 1) });
  await w.run(60);
  const log = w.session.log.list();
  const request = log.find((e) => e.type === EVENT.REQUEST);
  assert.deepEqual(Object.keys(request).sort(), ['at', 'from', 'src', 'to', 'type']);
  const answer = log.find((e) => e.type === EVENT.ANSWER);
  assert.equal(answer.from, request.from);
  assert.ok(answer.took >= 1);
  assert.ok(log.some((e) => e.type === EVENT.FAIL && e.took >= 30));
  assert.ok(log.some((e) => e.type === EVENT.COVERAGE && e.to > e.from));
});

test('the log is kept across a video change, marked by an event, and emptied when the session stops', async () => {
  const w = await playing();
  w.openVideo(B, 1);
  await w.run(10);
  const log = w.session.log.list();
  assert.ok(log.some((e) => e.type === EVENT.VIDEO_CHANGE));
  assert.ok(log[0].at < 1000);
  assert.ok(log.some((e) => e.type === EVENT.SCOUT_VIDEO && e.other === false));
  w.session.stop();
  assert.deepEqual(w.session.debugInfo().events, []);
  await w.run(2);
  assert.deepEqual(w.session.debugInfo().events, []);
});

test('the debug text shows the newest events, one per line, and all of them as one JSON line', async () => {
  const w = await playing();
  w.seek(NEAR_END_SEC);
  await w.run(15);
  const info = w.session.debugInfo();
  const text = formatDebugInfo([
    ['Events', describeEvents(RUNNING, info)],
    ['Events (JSON)', eventsJson(RUNNING, info)],
  ]);
  const [events, json] = text.split('\n\n');
  const lines = events.split('\n').slice(1);
  assert.equal(lines.length, info.events.length);
  assert.match(text, /\+20\.\d s {2}page {4}seeked 597\.50 s\n/);
  assert.match(text, /page {4}wait-end at 597\.50 s, covered to the last part\n/);
  assert.match(text, /\+20\.\d s {2}session cmd-seek 597\.50 s\n/);
  assert.match(text, /\+2\d\.\d s {2}scout {3}scout-jump \d+\.\d\d s to 59\d\.\d\d s\n/);
  assert.equal(json.split('\n').length, 2);
  assert.deepEqual(JSON.parse(json.split('\n')[1]), info.events);
  assert.doesNotMatch(text, new RegExp(`${A}|youtube|watch\\?|Line\\d|[a-z]{4}\\.`));
});

test('the debug text shows at most the last hundred events and says how many more the JSON line has', () => {
  const log = new EventLog(0);
  for (let i = 0; i < EVENT_LOG_SIZE; i++) log.add(EVENT_SRC.SCOUT, EVENT.SCOUT_PAUSED, { time: i }, i * 10);
  const info = { events: log.list() };
  const rows = describeEvents(RUNNING, info);
  assert.equal(rows.length, EVENTS_SHOWN + 1);
  assert.equal(rows[0][1], `${EVENT_LOG_SIZE - EVENTS_SHOWN} earlier events are only in the JSON line below`);
  assert.equal(rows.at(-1)[1], `+3.0 s  scout   scout-paused at ${(EVENT_LOG_SIZE - 1).toFixed(2)} s`);
  assert.equal(JSON.parse(eventsJson(RUNNING, info)[0][1]).length, EVENT_LOG_SIZE);
  assert.deepEqual(describeEvents({ status: 'idle' }, info), []);
  assert.deepEqual(eventsJson(RUNNING, { events: [] }), []);
  assert.deepEqual(describeEvents(RUNNING, null), []);
});

test('every event type reads as a line', () => {
  const sample = { time: 1, from: 1, to: 2, took: 1, rate: 1.5, coveredTo: 3, holdMs: 1000, holdLeftMs: 500, why: WAIT_END.LAST_PART, code: ERROR_CODE.WATCH_SEEK_STORM, other: true, ranOut: true, paused: true };
  for (const type of Object.values(EVENT)) {
    const line = describeEvent({ at: 1500, src: EVENT_SRC.SESSION, type, ...sample });
    assert.match(line, new RegExp(`^\\+1\\.5 s {2}session ${type}`));
    assert.doesNotMatch(line, /undefined|NaN|\?$/);
  }
  assert.equal(describeEvent({ at: 0, src: EVENT_SRC.PAGE, type: EVENT.CUES, time: 1, holdMs: 0 }), '+0.0 s  page    cues at 1.00 s, not covered');
});

test('watchdog codes are lookahead codes that reach the uninstall answers', () => {
  for (const code of WATCH_CODES) {
    assert.equal(errorCode(SOURCE.LOOKAHEAD, code), code);
    const stored = mergeDiagnostics({ since: '0.1.35' }, changes.sessionError(SOURCE.LOOKAHEAD, code)());
    assert.equal(diagnosticParams(stored, null).error, code);
  }
  assert.deepEqual(new Set(WATCH_CODES).size, 5);
});

test('a page left waiting with nothing happening is reported once', async () => {
  const w = await openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, duration: DURATION_SEC, took: 2, pageReports: true });
  w.lost = [0, DURATION_SEC];
  await w.run(STUCK_WAIT_MS / 1000 - 2);
  assert.equal(fired(w, ERROR_CODE.WATCH_STUCK_WAIT), 0);
  assert.equal(w.page.video.paused, true);
  await w.run(5);
  assert.equal(fired(w, ERROR_CODE.WATCH_STUCK_WAIT), 1);
  assert.ok(w.session.log.list().some((e) => e.type === EVENT.WATCH && e.code === ERROR_CODE.WATCH_STUCK_WAIT));
  await w.run(120);
  assert.equal(fired(w, ERROR_CODE.WATCH_STUCK_WAIT), 1);
});

test('a Titl tab that stops on the last frame without ending is logged once, not reported as an error', async () => {
  const w = await playing();
  w.stallsAtEnd = true;
  w.seek(NEAR_END_SEC);
  const logged = () => w.session.log.list().filter((e) => e.type === EVENT.WATCH && e.code === ERROR_CODE.WATCH_SCOUT_STALLED_END).length;
  await w.run(4);
  assert.equal(logged(), 0);
  await w.run(4);
  assert.equal(logged(), 1);
  assert.equal(w.scout.ended, false);
  await w.run(60);
  assert.equal(logged(), 1);
  assert.equal(fired(w, ERROR_CODE.WATCH_SCOUT_STALLED_END), 0);
  assert.ok(w.ended);
});

test('a Titl tab that ignores a seek is reported once, however many seeks it ignores', async () => {
  const w = await playing();
  w.ignoresSeeks = true;
  w.seek(MID_SEC);
  await w.run(4);
  assert.equal(fired(w, ERROR_CODE.WATCH_SEEK_IGNORED), 0);
  await w.run(3);
  assert.equal(fired(w, ERROR_CODE.WATCH_SEEK_IGNORED), 1);
  await w.run(120);
  assert.ok(w.ignoredSeeks.length > 1);
  assert.equal(fired(w, ERROR_CODE.WATCH_SEEK_IGNORED), 1);
});

test('many seeks in a minute are reported once, and again in a later storm', async () => {
  const w = await playing();
  for (let i = 0; i < 12; i++) {
    w.seek(60 + i * 40);
    await w.run(8);
  }
  assert.equal(fired(w, ERROR_CODE.WATCH_SEEK_STORM), 1);
  await w.run(90);
  for (let i = 0; i < 7; i++) {
    w.seek(100 + i * 40);
    await w.run(3);
  }
  assert.equal(fired(w, ERROR_CODE.WATCH_SEEK_STORM), 2);
});

test('a page that missed the subtitles the session sent is reported once', async () => {
  const w = await playing({ took: 8 });
  w.dropCues = 1;
  w.seek(MID_SEC);
  await w.run(30);
  assert.equal(w.droppedCues.length, 1);
  assert.equal(fired(w, ERROR_CODE.WATCH_COVERAGE_MISMATCH), 1);
  w.dropCues = 1000;
  w.seek(MID_SEC + 100);
  await w.run(60);
  assert.equal(fired(w, ERROR_CODE.WATCH_COVERAGE_MISMATCH), 2);
});

test('in normal use no watchdog fires', async () => {
  const w = await playing();
  await w.run(60);
  w.seek(MID_SEC);
  await w.run(60);
  w.page.video.pause();
  await w.run(40);
  w.page.video.startPlaying();
  w.seek(NEAR_END_SEC);
  await w.run(30);
  assert.ok(w.ended);
  assert.deepEqual(watches(w), []);
  const paused = await openLookahead(LookaheadSession, { took: 1 });
  await paused.run(120);
  assert.deepEqual(watches(paused), []);
});

test('watchdogs only report: what the pages and the Titl tab are told is the same without them', async () => {
  const run = async (watching) => {
    const w = await playing();
    if (!watching) w.session.watch = () => {};
    w.stallsAtEnd = true;
    w.ignoresSeeks = true;
    w.seek(MID_SEC);
    await w.run(40);
    return { notices: w.notices, statuses: w.statuses, seeks: w.ignoredSeeks.map(({ to }) => to), coverage: w.coverage, paused: w.page.video.paused, time: w.page.video.currentTime, watched: watches(w).length };
  };
  const [on, off] = [await run(true), await run(false)];
  assert.ok(on.watched > 0);
  assert.equal(off.watched, 0);
  assert.deepEqual({ ...on, watched: 0 }, off);
});

test('a repeated command is counted on the first one until another session or Titl tab event comes', () => {
  const log = new EventLog(STARTED_AT);
  const at = (ms) => STARTED_AT + ms;
  log.add(EVENT_SRC.SESSION, EVENT.CMD_PLAY, {}, at(100));
  log.add(EVENT_SRC.SESSION, EVENT.CMD_PLAY, {}, at(200));
  log.addPage([{ at: 250, type: EVENT.PAUSE, time: 1, paused: true }], 250, at(250));
  log.add(EVENT_SRC.SESSION, EVENT.CMD_PLAY, {}, at(300));
  log.add(EVENT_SRC.SESSION, EVENT.CMD_SEEK, { to: 5 }, at(400));
  log.add(EVENT_SRC.SESSION, EVENT.CMD_SEEK, { to: 5.001 }, at(500));
  log.add(EVENT_SRC.SESSION, EVENT.CMD_SEEK, { to: 6 }, at(600));
  log.add(EVENT_SRC.SCOUT, EVENT.SCOUT_PAUSED, { time: 6 }, at(700));
  log.add(EVENT_SRC.SESSION, EVENT.CMD_SEEK, { to: 6 }, at(800));
  log.add(EVENT_SRC.SESSION, EVENT.REQUEST, { from: 0, to: 8 }, at(900));
  log.add(EVENT_SRC.SESSION, EVENT.REQUEST, { from: 0, to: 8 }, at(1000));
  assert.deepEqual(log.list(), [
    { at: 100, src: EVENT_SRC.SESSION, type: EVENT.CMD_PLAY, count: 3 },
    { at: 250, src: EVENT_SRC.PAGE, type: EVENT.PAUSE, time: 1, paused: true },
    { at: 400, src: EVENT_SRC.SESSION, type: EVENT.CMD_SEEK, to: 5, count: 2 },
    { at: 600, src: EVENT_SRC.SESSION, type: EVENT.CMD_SEEK, to: 6 },
    { at: 700, src: EVENT_SRC.SCOUT, type: EVENT.SCOUT_PAUSED, time: 6 },
    { at: 800, src: EVENT_SRC.SESSION, type: EVENT.CMD_SEEK, to: 6 },
    { at: 900, src: EVENT_SRC.SESSION, type: EVENT.REQUEST, from: 0, to: 8 },
    { at: 1000, src: EVENT_SRC.SESSION, type: EVENT.REQUEST, from: 0, to: 8 },
  ]);
  assert.equal(describeEvent(log.list()[0]), '+0.1 s  session cmd-play ×3');
  assert.equal(describeEvent(log.list()[2]), '+0.4 s  session cmd-seek 5.00 s ×2');
  log.clear(at(2000));
  log.add(EVENT_SRC.SESSION, EVENT.CMD_PLAY, {}, at(2100));
  assert.deepEqual(log.list(), [{ at: 100, src: EVENT_SRC.SESSION, type: EVENT.CMD_PLAY }]);
});

test('times are kept to hundredths of a second, request times to milliseconds, hold times to whole milliseconds', () => {
  const log = new EventLog(STARTED_AT);
  log.add(EVENT_SRC.SESSION, EVENT.ANSWER, { from: 702.9986930453515, to: 714.2249999, took: 1.23456789 }, STARTED_AT + 10);
  log.add(EVENT_SRC.SESSION, EVENT.CMD_RATE, { rate: 1.123456 }, STARTED_AT + 20);
  log.add(EVENT_SRC.SCOUT, EVENT.SCOUT_JUMP, { from: 1.005001, to: 2.333333 }, STARTED_AT + 30);
  log.addPage(
    [
      { at: 40, type: EVENT.CUES, time: 700.123456, coveredTo: 734.5867, holdMs: 1639.270422902511 },
      { at: 50, type: EVENT.HOLD, time: 700.5, holdLeftMs: 99.5 },
      { at: 60, type: EVENT.RATECHANGE, time: 701, paused: false, rate: 1.75 },
    ],
    60,
    STARTED_AT + 60,
  );
  assert.deepEqual(log.list(), [
    { at: 10, src: EVENT_SRC.SESSION, type: EVENT.ANSWER, from: 703, to: 714.22, took: 1.235 },
    { at: 20, src: EVENT_SRC.SESSION, type: EVENT.CMD_RATE, rate: 1.123456 },
    { at: 30, src: EVENT_SRC.SCOUT, type: EVENT.SCOUT_JUMP, from: 1.01, to: 2.33 },
    { at: 40, src: EVENT_SRC.PAGE, type: EVENT.CUES, time: 700.12, coveredTo: 734.59, holdMs: 1639 },
    { at: 50, src: EVENT_SRC.PAGE, type: EVENT.HOLD, time: 700.5, holdLeftMs: 100 },
    { at: 60, src: EVENT_SRC.PAGE, type: EVENT.RATECHANGE, time: 701, paused: false, rate: 1.75 },
  ]);
});

test('a Titl tab that takes long to load is told to play again and again, logged as one command with a count', async () => {
  const w = await openLookahead(LookaheadSession, { origin: ORIGIN.PAGE, duration: DURATION_SEC, took: 2, pageReports: true });
  Object.assign(w.scout, { paused: true });
  w.plays = false;
  let sent = 0;
  const { command } = w.session;
  w.session.command = (cmd) => {
    if (cmd.play && cmd.seek == null) sent++;
    return command.call(w.session, cmd);
  };
  await w.run(LOADING_SEC);
  w.plays = true;
  await w.run(LOADING_SEC);
  const plays = w.session.log.list().filter((e) => e.type === EVENT.CMD_PLAY);
  assert.ok(sent > LOADING_SEC * 2);
  assert.deepEqual(plays.map(({ count }) => count), [sent]);
  assert.equal(w.scout.paused, false);
  const lines = describeEvents(RUNNING, w.session.debugInfo()).map(([, line]) => line);
  assert.ok(lines.includes(`+0.5 s  session cmd-play ×${sent}`), lines.join('\n'));
});
