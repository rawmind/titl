import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AUTO, DEFAULTS } from '../src/settings.js';
import { spokenView } from '../src/spoken.js';

test('the spoken language is detected by default', () => {
  assert.equal(DEFAULTS.language, AUTO);
});

test('the hint shows for automatic detection, the detected language only while running', () => {
  assert.deepEqual(spokenView(AUTO, undefined), { auto: true, detected: null });
  assert.deepEqual(spokenView(AUTO, { status: 'idle', language: 'sr' }), { auto: true, detected: null });
  assert.deepEqual(spokenView(AUTO, { status: 'running', serverLanguage: AUTO }), { auto: true, detected: null });
  assert.deepEqual(spokenView(AUTO, { status: 'running', serverLanguage: AUTO, language: 'sr' }), { auto: true, detected: 'sr' });
  assert.deepEqual(spokenView(AUTO, { status: 'running', serverLanguage: 'hr', language: 'hr' }), { auto: true, detected: null });
  assert.deepEqual(spokenView('hr', { status: 'running', language: 'hr' }), { auto: false, detected: null });
});

test('the popup has a spoken language list with a hint for screen readers', () => {
  const html = readFileSync(new URL('../src/popup.html', import.meta.url), 'utf8');
  assert.match(html, /<label for="spoken"/);
  assert.match(html, /<select id="spoken">/);
  assert.match(html, /id="spokenHint"[^>]*aria-labelledby="spokenTip"/);
  assert.match(html, /id="spokenTip"/);
});
