import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RATING_AFTER_SESSIONS,
  RATING_MIN_SESSION_MS,
  countSession,
  feedbackUrl,
  browserName,
  finish,
  reviewsUrl,
  shouldAsk,
  systemName,
} from '../src/rating.js';

const sessions = (n) => Array.from({ length: n }).reduce((r) => countSession(r, RATING_MIN_SESSION_MS), undefined);

test('asks only after enough real sessions', () => {
  assert.equal(shouldAsk(undefined), false);
  assert.equal(shouldAsk(sessions(RATING_AFTER_SESSIONS - 1)), false);
  assert.equal(shouldAsk(sessions(RATING_AFTER_SESSIONS)), true);
});

test('short or failed sessions do not count', () => {
  assert.equal(countSession(undefined, RATING_MIN_SESSION_MS - 1).sessions, 0);
  assert.equal(countSession(undefined, Number.NaN).sessions, 0);
});

test('never asks again after any answer', () => {
  const done = finish(sessions(RATING_AFTER_SESSIONS));
  assert.equal(shouldAsk(done), false);
  assert.equal(countSession(done, RATING_MIN_SESSION_MS), done);
  assert.equal(shouldAsk(countSession(done, RATING_MIN_SESSION_MS)), false);
});

test('links go to the store reviews and a pre-filled GitHub issue', () => {
  assert.equal(reviewsUrl(), 'https://chromewebstore.google.com/detail/bpapgchpopccpbgbkfldmdmfmddgoeme/reviews');
  const report = new URL(feedbackUrl('0.1.27'));
  assert.equal(`${report.origin}${report.pathname}`, 'https://github.com/rawmind/titl/issues/new');
  assert.equal(report.searchParams.get('template'), 'bug_report.yml');
  assert.equal(report.searchParams.get('extra'), 'Titl extension 0.1.27');
  assert.equal(
    new URL(feedbackUrl('0.1.27', 'Edge 131', 'Windows x86-64')).searchParams.get('extra'),
    'Titl extension 0.1.27 · Edge 131 · Windows x86-64',
  );
});

test('names the browser and system for the bug report', () => {
  const brands = (name) => [{ brand: 'Not A Brand', version: '24' }, { brand: 'Chromium', version: '131' }, { brand: name, version: '131' }];
  assert.equal(browserName(brands('Google Chrome')), 'Chrome 131');
  assert.equal(browserName(brands('Microsoft Edge')), 'Edge 131');
  assert.equal(browserName(brands('Chromium')), 'Chromium 131');
  assert.equal(browserName(brands('Google Chrome'), true), 'Brave');
  assert.equal(browserName(undefined), 'Other');
  assert.equal(systemName({ os: 'mac', arch: 'arm' }), 'macOS arm');
  assert.equal(systemName({ os: 'win', arch: 'x86-64' }), 'Windows x86-64');
  assert.equal(systemName(undefined), 'Other');
});
