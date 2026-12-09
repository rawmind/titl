import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RATING_AFTER_SESSIONS,
  RATING_MIN_DAYS,
  RATING_QUIET_AFTER_ERROR_MS,
  RATING_RETRY_SESSIONS,
  RATING_MIN_SESSION_MS,
  countSession,
  MAX_REPORT_URL,
  emailUrl,
  CLIPBOARD_NOTE,
  codeFence,
  feedbackUrl,
  recentError,
  reportFits,
  sessionCounts,
  finish,
  reported,
  reviewsUrl,
  shouldAsk,
} from '../src/rating.js';

const DAY = 24 * 60 * 60 * 1000;
const START = new Date(2026, 11, 1, 20, 0).getTime();
const sessions = (n, spacing = DAY) => Array.from({ length: n }).reduce((r, _, i) => countSession(r, RATING_MIN_SESSION_MS, START + i * spacing), undefined);

test('asks only after enough real sessions', () => {
  assert.equal(shouldAsk(undefined), false);
  assert.equal(shouldAsk(sessions(RATING_AFTER_SESSIONS - 1)), false);
  assert.equal(shouldAsk(sessions(RATING_AFTER_SESSIONS)), true);
});

test('short or failed sessions do not count and do not change what is stored', () => {
  const stored = sessions(2);
  for (const ms of [RATING_MIN_SESSION_MS - 1, 0, -5, Number.NaN, undefined, null]) {
    assert.equal(countSession(undefined, ms), undefined);
    assert.equal(countSession(stored, ms), stored);
  }
});

test('never asks again after any answer', () => {
  const done = finish(sessions(RATING_AFTER_SESSIONS));
  assert.equal(shouldAsk(done), false);
  assert.equal(countSession(done, RATING_MIN_SESSION_MS), done);
  assert.equal(shouldAsk(countSession(done, RATING_MIN_SESSION_MS)), false);
});

test('links go to the store reviews and a pre-filled GitHub issue', () => {
  assert.equal(reviewsUrl(), 'https://chromewebstore.google.com/detail/bpapgchpopccpbgbkfldmdmfmddgoeme/reviews?utm_source=titl&utm_medium=rating_prompt');
  const report = new URL(feedbackUrl('0.1.27'));
  assert.equal(`${report.origin}${report.pathname}`, 'https://github.com/rawmind/titl/issues/new');
  assert.equal(report.searchParams.get('template'), 'in_app_issue.yml');
  assert.equal(report.searchParams.get('extra'), 'Titl extension 0.1.27');
  assert.equal(
    new URL(feedbackUrl('0.1.27', 'Edge 131', 'Windows x86-64')).searchParams.get('extra'),
    'Titl extension 0.1.27 · Edge 131 · Windows x86-64',
  );
});

test('report carries debug info in the form\'s folded block', () => {
  const url = new URL(feedbackUrl('0.1.27', 'Chrome 131', 'mac arm', '[Titl]\nversion: 0.1.27'));
  const debug = url.searchParams.get('debug');
  assert.match(debug, /^<details>\n<summary>Debug info<\/summary>\n\n```text\n\[Titl\]\nversion: 0\.1\.27\n```\n\n<\/details>\n$/);
  assert.equal(url.searchParams.has('extra'), false);
  assert.equal(new URL(feedbackUrl('0.1.27')).searchParams.has('debug'), false);
  assert.ok(MAX_REPORT_URL <= 8192);
});

test('after a problem report it asks once more, later', () => {
  const asked = sessions(RATING_AFTER_SESSIONS);
  let rating = reported(asked);
  assert.equal(shouldAsk(rating), false);
  for (let i = 1; i < RATING_RETRY_SESSIONS; i += 1) rating = countSession(rating, RATING_MIN_SESSION_MS);
  assert.equal(shouldAsk(rating), false);
  rating = countSession(rating, RATING_MIN_SESSION_MS);
  assert.equal(shouldAsk(rating), true);
  assert.equal(shouldAsk(reported(rating)), false);
  assert.equal(shouldAsk(countSession(reported(rating), RATING_MIN_SESSION_MS * 100)), false);
  assert.equal(shouldAsk(finish(rating)), false);
});

test('needs sessions on at least two different days', () => {
  const sameEvening = sessions(10, 10 * 60 * 1000);
  assert.equal(sameEvening.days.length, 1);
  assert.equal(shouldAsk(sameEvening), false);
  assert.equal(shouldAsk(countSession(sameEvening, RATING_MIN_SESSION_MS, START + DAY)), true);
  assert.equal(sessions(30).days.length, RATING_MIN_DAYS);
});

test('email fallback goes to the project address with the version in the subject', () => {
  assert.equal(emailUrl('0.1.27'), 'mailto:titl@devs.team?subject=Titl%200.1.27%3A%20problem%20report');
});

test('a report never revives a finished prompt', () => {
  const done = finish(sessions(RATING_AFTER_SESSIONS));
  assert.equal(reported(done), done);
  assert.equal(shouldAsk(reported(done)), false);
  assert.equal(reported(undefined).askAt, RATING_RETRY_SESSIONS);
});

test('old or partial stored values never break the prompt', () => {
  for (const value of [undefined, null, {}, { sessions: 99 }, { status: 'reported' }, { days: ['2026-12-01', '2026-12-02'] }]) {
    assert.doesNotThrow(() => shouldAsk(value));
    assert.doesNotThrow(() => countSession(value, RATING_MIN_SESSION_MS));
  }
  assert.equal(shouldAsk({ sessions: 99 }), false);
  assert.equal(shouldAsk({ status: 'reported', sessions: 50 }), false);
});

test('debug info keeps its folded block even when it contains code fences', () => {
  assert.equal(codeFence('plain'), '```');
  assert.equal(codeFence('error ```json``` and ````x````'), '`````');
  const block = new URL(feedbackUrl('0.1.27', null, null, 'oops ```')).searchParams.get('debug');
  assert.match(block, /\n````text\noops ```\n````\n/);
});

test('long debug info falls back to a note about the clipboard', () => {
  const note = new URL(feedbackUrl('0.1.27', 'Chrome 131', 'mac arm', null, CLIPBOARD_NOTE)).searchParams.get('extra');
  assert.equal(note, `Titl extension 0.1.27 · Chrome 131 · mac arm\n\n${CLIPBOARD_NOTE}`);
  assert.equal(reportFits(feedbackUrl('0.1.27', null, null, 'x'.repeat(100))), true);
  assert.equal(reportFits(feedbackUrl('0.1.27', null, null, '/ '.repeat(3000))), false);
});

test('only healthy sessions count', () => {
  const durationMs = RATING_MIN_SESSION_MS;
  assert.equal(sessionCounts({ durationMs }), true);
  assert.equal(sessionCounts({ durationMs, cues: 12, requests: 20, failures: 2 }), true);
  assert.equal(sessionCounts({ durationMs: durationMs - 1 }), false);
  assert.equal(sessionCounts({ durationMs, error: 'whisper-server is not running' }), false);
  assert.equal(sessionCounts({ durationMs, cues: 0, requests: 20, failures: 0 }), false);
  assert.equal(sessionCounts({ durationMs, cues: 3, requests: 20, failures: 15 }), false);
});

test('no prompt shortly after an error', () => {
  const now = 1_000_000_000;
  assert.equal(recentError(undefined, now), false);
  assert.equal(recentError([{ at: now - RATING_QUIET_AFTER_ERROR_MS - 1 }], now), false);
  assert.equal(recentError([{ at: now - 1000 }], now), true);
});
