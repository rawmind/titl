import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BACKEND, DIAGNOSTIC_PARAMS, ERROR_CODE, HELPER_MESSAGES, SOURCE, backendFrom, browserVersion, changes, diagnosticParams, diagnosticsSettled, errorCode, exitCode, helperBackend, helperStatusCode, isStartSource, mergeDiagnostics, recordDiagnostics, seedDiagnostics } from '../src/diagnostics.js';
import { DIAGNOSTIC_PARAMS as PAGE_PARAMS } from '../src/diagnostic-params.js';
import { HELPER } from '../src/helper.js';
import { HELPER_MISSING } from '../src/server.js';
import { MODE } from '../src/settings.js';

test('errors become fixed codes, by where they came from first', () => {
  const cases = [
    [SOURCE.START, HELPER_MISSING, ERROR_CODE.HELPER_MISSING],
    [SOURCE.START, 'Auto-start helper stopped: Access to the specified native messaging host is forbidden.', ERROR_CODE.HELPER_FORBIDDEN],
    [SOURCE.START, 'Auto-start helper stopped: Failed to start native messaging host.', ERROR_CODE.HELPER_LAUNCH_FAILED],
    [SOURCE.START, 'Auto-start helper stopped: Native host has exited.', ERROR_CODE.HELPER_CRASHED],
    [SOURCE.START, 'Auto-start helper stopped: Error when communicating with the native messaging host.', ERROR_CODE.HELPER_DISCONNECTED],
    [SOURCE.START, 'not installed: run `titl install` (C:\\Users\\Ana\\AppData\\Local\\titl\\config.json missing)', ERROR_CODE.HELPER_NOT_SET_UP],
    [SOURCE.START, 'cannot open C:\\Users\\Ana\\titl\\server.log: denied', ERROR_CODE.HELPER_FILES],
    [SOURCE.START, 'no free port between 10000 and 65535', ERROR_CODE.NO_FREE_PORT],
    [SOURCE.START, 'cannot start C:\\Users\\Ana\\titl\\whisper-server.exe: The system cannot find the file specified.', ERROR_CODE.WHISPER_MISSING],
    [SOURCE.START, 'whisper-server did not start in time', ERROR_CODE.WHISPER_START_FAILED],
    [SOURCE.START, 'whisper-server could not start', ERROR_CODE.WHISPER_START_FAILED],
    [SOURCE.START, 'whisper-server exited (exit code: 0xc000001d); see C:\\x\\server.log', ERROR_CODE.WHISPER_START_FAILED],
    [SOURCE.START, 'Cannot reach whisper-server at http://127.0.0.1:8080/inference', ERROR_CODE.WHISPER_UNREACHABLE],
    [SOURCE.WHISPER_REQUEST, 'whisper-server returned HTTP 500', ERROR_CODE.WHISPER_FAILED],
    [SOURCE.START, 'Cannot access contents of the page. Extension manifest must request permission to access the respective host.', ERROR_CODE.PAGE_UNAVAILABLE],
    [SOURCE.START, 'Could not establish connection. Receiving end does not exist.', ERROR_CODE.PAGE_UNAVAILABLE],
    [SOURCE.START, 'Failed to start audio capture', ERROR_CODE.CAPTURE_FAILED],
    [SOURCE.START, 'Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured.', ERROR_CODE.CAPTURE_FAILED],
    [SOURCE.START, 'Cannot capture a tab with an active stream.', ERROR_CODE.CAPTURE_FAILED],
    [SOURCE.START, 'Error starting tab capture', ERROR_CODE.CAPTURE_FAILED],
    [SOURCE.START, 'C:\\Users\\Ana\\AppData\\Local\\titl\\config.json: expected value at line 1 column 1', ERROR_CODE.HELPER_NOT_SET_UP],
    [SOURCE.SCOUT_CAPTURE, 'NotAllowedError', ERROR_CODE.CAPTURE_FAILED],
    [SOURCE.LLM, 'Model API returned 403: {"error":"Forbidden"}', ERROR_CODE.MODEL_API_FAILED],
    [SOURCE.TRANSLATION, 'Unable to create translator for the given source and target language.', ERROR_CODE.TRANSLATOR_UNAVAILABLE],
    [SOURCE.LOOKAHEAD, ERROR_CODE.SCOUT_NOT_LOADED, ERROR_CODE.SCOUT_NOT_LOADED],
    [SOURCE.LOOKAHEAD, ERROR_CODE.SCOUT_PAUSED, ERROR_CODE.SCOUT_PAUSED],
    [SOURCE.LOOKAHEAD, ERROR_CODE.SCOUT_NO_AUDIO, ERROR_CODE.SCOUT_NO_AUDIO],
    [SOURCE.LOOKAHEAD, ERROR_CODE.AUDIO_SILENT, ERROR_CODE.AUDIO_SILENT],
    [SOURCE.LOOKAHEAD, ERROR_CODE.WHISPER_NO_TEXT, ERROR_CODE.WHISPER_NO_TEXT],
    [SOURCE.LOOKAHEAD, ERROR_CODE.WHISPER_SLOW, ERROR_CODE.WHISPER_SLOW],
    [SOURCE.LOOKAHEAD, ERROR_CODE.WORKER_RESTARTED, ERROR_CODE.WORKER_RESTARTED],
    [SOURCE.LOOKAHEAD, 'My video title', ERROR_CODE.OTHER],
    ['background', 'Cannot read properties of undefined (reading \'id\') at capture.js', ERROR_CODE.OTHER],
  ];
  for (const [source, message, code] of cases) assert.equal(errorCode(source, message), code, message);
  assert.equal(errorCode(SOURCE.START, ''), null);
  for (const code of Object.values(ERROR_CODE)) assert.match(code, /^[a-z-]+$/);
});

test('only whisper-server\'s numeric exit code is kept', () => {
  assert.equal(exitCode('whisper-server exited (exit code: 0xC0000135); see C:\\Users\\Ana\\log'), '0xc0000135');
  assert.equal(exitCode('whisper-server exited (exit status: 1); see /home/ana/log'), '1');
  assert.equal(exitCode('whisper-server exited (signal: 9 (SIGKILL)); see /x'), null);
  assert.equal(exitCode('exit code: 0x1; whisper-server exited (exit code: Ana)'), null);
});

test('the welcome page\'s helper check maps to the same codes', () => {
  assert.equal(helperStatusCode(HELPER.MISSING), ERROR_CODE.HELPER_MISSING);
  assert.equal(helperStatusCode(HELPER.FORBIDDEN), ERROR_CODE.HELPER_FORBIDDEN);
  assert.equal(helperStatusCode(HELPER.SILENT), ERROR_CODE.HELPER_SILENT);
  assert.equal(helperStatusCode(HELPER.BROKEN, 'Native host has exited.'), ERROR_CODE.HELPER_CRASHED);
  assert.equal(helperStatusCode(HELPER.CONNECTED), null);
});

test('GPU or CPU comes from the helper when it knows, else from speed, and an estimate never replaces the answer', () => {
  assert.equal(helperBackend({ gpu: true }), BACKEND.GPU);
  assert.equal(helperBackend({ gpu: false }), BACKEND.CPU);
  assert.equal(helperBackend({}), null);
  assert.equal(backendFrom({ requestMs: 500, audioSec: 10 }), BACKEND.GPU);
  assert.equal(backendFrom({ requestMs: 8000, audioSec: 10 }), BACKEND.CPU);
  assert.equal(backendFrom({ requestMs: 3000, audioSec: 10 }), BACKEND.UNCLEAR);
  assert.deepEqual(changes.backend(BACKEND.CPU, false)({ backend: BACKEND.GPU, backendExact: true }), {});
  assert.deepEqual(changes.backend(BACKEND.CPU, true)({ backend: BACKEND.GPU, backendExact: true }), { backend: BACKEND.CPU, backendExact: true });
});

test('only the browser name and major version are kept', () => {
  assert.equal(browserVersion({ userAgentData: { brands: [{ brand: 'Google Chrome', version: '143' }] } }), 'chrome-143');
  assert.equal(browserVersion({ userAgentData: { brands: [{ brand: 'Microsoft Edge', version: '142' }] } }), 'edge-142');
  assert.equal(browserVersion({ userAgent: 'Node.js/24' }), null);
});

test('unknown stays out of the answer, and existing helper users start as reached without sending their session count', () => {
  assert.deepEqual(diagnosticParams(seedDiagnostics('0.1.33', null, {}), null), { since: '0.1.33', start: 'none', error: 'none' });
  assert.deepEqual(diagnosticParams(seedDiagnostics('0.1.33', { sessions: 4 }, { autoStartServer: true }), null), { since: '0.1.33', helper: 'yes', start: 'none', error: 'none' });
  assert.deepEqual(diagnosticParams(seedDiagnostics('0.1.33', { sessions: 4 }, { autoStartServer: false }), null), { since: '0.1.33', start: 'none', error: 'none' });
  const full = { since: '0.1.33', helper: 'yes', starts: 5, shown: 2, startError: 'none', error: 'whisper-failed', translationError: 'model-api-failed', exit: '0x1', backend: BACKEND.CPU, mode: MODE.LIVE, watches: { [ERROR_CODE.WATCH_STUCK_WAIT]: 1 }, waits: { total: 2, long: 1, veryLong: 0 }, gaveUp: { user: 1, stop: 0 }, playedMs: 60_000, coveredMs: 45_000, speed: 0.031, watchedMs: 120_000, lastMs: 60_000, trfail: 0, cpu: 'x64.8', ram: '16', gpu: 'cuda', gpuv: 'nvidia', vram: '12', model: 'small', osv: '15' };
  assert.deepEqual(Object.keys(diagnosticParams(full, 'chrome-143')), DIAGNOSTIC_PARAMS);
  assert.deepEqual(PAGE_PARAMS, DIAGNOSTIC_PARAMS);
});

test('a reached helper stays reached, and start, session and translation errors are kept apart and cleared at the right time', () => {
  const step = (d, change) => mergeDiagnostics(d, typeof change === 'function' ? change(d) : change);
  let d = step({}, changes.helperFailed(ERROR_CODE.HELPER_MISSING));
  assert.deepEqual([d.helper, d.startError], ['no', ERROR_CODE.HELPER_MISSING]);
  d = step(d, changes.helperReplied);
  assert.deepEqual([d.helper, d.startError], ['yes', ERROR_CODE.NONE]);
  d = step(d, changes.startFailed(ERROR_CODE.WHISPER_START_FAILED, '0xc0000135'));
  d = step(d, changes.helperReplied);
  assert.deepEqual([d.startError, d.exit], [ERROR_CODE.WHISPER_START_FAILED, '0xc0000135']);
  d = step(d, changes.startFailed(ERROR_CODE.HELPER_CRASHED, null));
  assert.equal(d.helper, 'yes');
  assert.equal(diagnosticParams(d).exit, undefined);
  d = step(d, changes.sessionError(SOURCE.TRANSLATION, ERROR_CODE.TRANSLATOR_UNAVAILABLE));
  d = step(d, changes.sessionError(SOURCE.WHISPER_REQUEST, ERROR_CODE.WHISPER_FAILED));
  d = step(d, changes.running(MODE.LOOKAHEAD));
  assert.equal(d.startError, ERROR_CODE.NONE);
  d = step(d, changes.firstSubtitles);
  assert.deepEqual([d.shown, d.error, d.translationError], [1, ERROR_CODE.NONE, ERROR_CODE.TRANSLATOR_UNAVAILABLE]);
  assert.ok(isStartSource(SOURCE.RESTART));
});

test('the helper still sends every message these codes are read from', () => {
  const rust = ['host.rs', 'config.rs'].map((f) => readFileSync(new URL(`../helper/src/${f}`, import.meta.url), 'utf8')).join('\n');
  for (const message of Object.values(HELPER_MESSAGES)) assert.ok(rust.includes(message), message);
  assert.match(rust, /whisper-server exited \(\{status\}\)/);
});

test('writes are serialized and only a change is reported', async () => {
  const store = {};
  globalThis.chrome = { storage: { local: { get: async (key) => ({ [key]: structuredClone(store[key]) }), set: async (items) => Object.assign(store, structuredClone(items)) } } };
  const reported = [];
  const options = { seed: async () => ({ since: '1' }), onChange: async (d) => reported.push(d.starts) };
  await Promise.all([1, 2, 3].map(() => recordDiagnostics(changes.started, options)));
  recordDiagnostics({ mode: undefined }, options);
  await diagnosticsSettled();
  assert.equal(store.diagnostics.starts, 3);
  assert.deepEqual(reported, [1, 2, 3]);
});

test('a slow computer reported after the first subtitles stays until the first subtitles of the next session', () => {
  const slow = changes.sessionError(SOURCE.LOOKAHEAD, ERROR_CODE.WHISPER_SLOW);
  let d = {};
  for (const change of [changes.firstSubtitles, slow, changes.sessionStarted, changes.running(MODE.LOOKAHEAD)]) d = mergeDiagnostics(d, change(d));
  assert.equal(d.error, ERROR_CODE.WHISPER_SLOW);
  d = mergeDiagnostics(d, changes.firstSubtitles(d));
  assert.equal(d.error, ERROR_CODE.NONE);
});
