import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRANSLATION_TARGETS,
  WHISPER_LANGUAGES,
  languageLabel,
  languageName,
  languageOptions,
  translationOptions,
} from '../src/languages.js';
import { DEFAULTS, SERBIAN, validLanguageTag, validateSettings } from '../src/settings.js';

test('every Whisper language is a valid setting and listed once', () => {
  assert.equal(new Set(WHISPER_LANGUAGES).size, WHISPER_LANGUAGES.length);
  for (const code of WHISPER_LANGUAGES) assert.equal(validateSettings({ ...DEFAULTS, language: code }), null, code);
});

test('languages get readable names', () => {
  assert.equal(languageName(SERBIAN), 'Serbian');
  assert.equal(languageName('jw'), 'Javanese');
  assert.equal(languageLabel(SERBIAN), 'Serbian · српски');
  assert.equal(languageLabel('en'), 'English');
  assert.ok(languageOptions().every(({ name, code }) => name !== code), 'every language has a name');
});

test('options are sorted by English name and the default detects the language', () => {
  const names = languageOptions().map((o) => o.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
  assert.equal(DEFAULTS.language, 'auto');
  assert.ok(languageOptions().some((o) => o.code === SERBIAN));
});

test('translation targets are sorted by name, off by default, and are valid settings', () => {
  const names = translationOptions().map((o) => o.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b, 'en')));
  assert.deepEqual(translationOptions().map((o) => o.code).sort(), [...TRANSLATION_TARGETS].sort());
  const russian = translationOptions('ru').map((o) => o.name);
  assert.deepEqual(russian, [...russian].sort((a, b) => a.localeCompare(b, 'ru')));
  assert.equal(DEFAULTS.translateTo, '');
  assert.equal(new Set(TRANSLATION_TARGETS).size, TRANSLATION_TARGETS.length);
  for (const code of TRANSLATION_TARGETS) {
    assert.equal(validateSettings({ ...DEFAULTS, translateTo: code }), null, code);
    assert.notEqual(languageName(code), code, code);
  }
});

test('translation targets are a language code with an optional region', () => {
  for (const tag of ['en', 'fil', 'pt-BR', 'zh-Hans']) assert.equal(validLanguageTag(tag), true, tag);
  for (const tag of ['', 'e', 'english', 'EN', 'pt-', 'pt-B', 'pt-BRAZIL', 'zh-Hans-CN', 'pt_BR']) assert.equal(validLanguageTag(tag), false, tag);
  assert.equal(validateSettings({ ...DEFAULTS, translateTo: '' }), null);
  assert.equal(validateSettings({ ...DEFAULTS, translateTo: 'pt-BR' }), null);
  assert.equal(validateSettings({ ...DEFAULTS, translateTo: 'pt-' }), 'Unknown translation language');
});
