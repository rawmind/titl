import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RATING_AFTER_SESSIONS,
  RATING_MIN_SESSION_MS,
  countSession,
  feedbackUrl,
  finish,
  reviewsUrl,
  shouldAsk,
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

test('links go to the store reviews and a problem report email', () => {
  assert.equal(reviewsUrl(), 'https://chromewebstore.google.com/detail/bpapgchpopccpbgbkfldmdmfmddgoeme/reviews');
  assert.equal(feedbackUrl('0.1.27'), 'mailto:titl@devs.team?subject=Titl%200.1.27%3A%20problem%20report');
});
