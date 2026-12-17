import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserFromBrands, browserName, describeLookahead, describeTiming, estimateBackend, fileName, formatDebugInfo, modelFor, shortArgs, modelInUse, modelName, serbianOffer } from '../src/debug.js';
import { CROATIAN, MODE, SERBIAN } from '../src/settings.js';

test('debug info is plain text, one section per block, empty values left out', () => {
  const text = formatDebugInfo([
    ['Titl', [['version', '0.1.18'], ['id', '']]],
    ['Helper', [['runs on', 'CPU'], ['threads', null]]],
    ['Session', []],
  ]);
  assert.equal(text, '[Titl]\nversion: 0.1.18\n\n[Helper]\nruns on: CPU\n\n[Session]\n-');
});

test('request timing reads as seconds and a real-time ratio', () => {
  assert.equal(describeTiming({ audioSec: 8, requestMs: 16000 }), '16.0 s for 8.0 s of audio (2.00× real time)');
  assert.equal(describeTiming(null), null);
});

test('browser name and version come from the user agent', () => {
  const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.7600.12 Safari/537.36';
  assert.equal(browserName(chrome), 'Chrome 150.0.7600.12');
  assert.equal(browserName(`${chrome} Edg/150.0.3000.5`), 'Edge 150.0.3000.5');
});

test('the full browser version comes from the brand list, preferring the real browser over Chromium', () => {
  const chrome = [{ brand: 'Not.A/Brand', version: '99.0.0.0' }, { brand: 'Chromium', version: '157.0.7660.4' }, { brand: 'Google Chrome', version: '157.0.7660.4' }];
  assert.equal(browserFromBrands(chrome), 'Chrome 157.0.7660.4');
  assert.equal(browserFromBrands([...chrome, { brand: 'Microsoft Edge', version: '157.0.3100.2' }]), 'Edge 157.0.3100.2');
  assert.equal(browserFromBrands([]), null);
  assert.equal(browserFromBrands(undefined), null);
});

test('without the new helper, CPU or GPU is estimated from speed and says so', () => {
  assert.match(estimateBackend({ audioSec: 8.9, requestMs: 400 }), /^probably GPU \(estimated from speed, 0\.04× real time; update the helper/);
  assert.match(estimateBackend({ audioSec: 8, requestMs: 16000 }), /^probably CPU \(estimated from speed, 2\.00× real time/);
  assert.match(estimateBackend({ audioSec: 10, requestMs: 3000 }), /^unclear \(estimated from speed, 0\.30×/);
  assert.match(estimateBackend(null), /^unknown: start subtitles once/);
});

test('lookahead debug info is empty outside a running lookahead session', () => {
  assert.deepEqual(describeLookahead({ status: 'idle' }, null), []);
  assert.deepEqual(describeLookahead({ status: 'running', mode: 'live' }, null), []);
});

test('a running lookahead session the worker forgot is reported as a problem', () => {
  const rows = describeLookahead({ status: 'running', mode: 'lookahead' }, null);
  assert.equal(rows.length, 1);
  assert.match(rows[0][1], /no lookahead session/);
});

test('lookahead debug info shows each step from scout capture to subtitles', () => {
  const now = 100_000;
  const rows = Object.fromEntries(
    describeLookahead(
      { status: 'running', mode: 'lookahead' },
      {
        startedAt: now - 60_000,
        videoId: 'abc',
        main: { time: 3, paused: true, ad: false },
        scout: { videoId: 'abc', time: 25.6, paused: false, ad: false, capture: { track: 'live', reads: 0, blocks: 0, sent: 0, recaptures: 3, error: null } },
        scoutStates: 120,
        scoutAt: now - 500,
        audioBlocks: 0,
        audioSec: 0,
        audioAt: null,
        otherVideoAudio: 0,
        coveredTo: null,
        transcriber: { requests: 0, failures: 0, silent: 0, lastError: null, buffered: 0 },
        cues: 0,
        seeks: 2,
      },
      now,
    ),
  );
  assert.equal(rows['running for'], '60.0 s');
  assert.equal(rows['main tab'], '3.0 s, paused');
  assert.equal(rows['scout tab'], '25.6 s, playing');
  assert.equal(rows['scout reports'], '120, last 0.5 s ago');
  assert.equal(rows['scout capture'], 'track live, 0 frames read, 0 blocks, 0 sent, 3 re-captures');
  assert.equal(rows['audio received'], '0 blocks, 0.0 s, last never');
  assert.equal(rows['whisper requests'], '0 sent, 0 failed, 0 silent windows skipped');
  assert.equal(rows['subtitles ready ahead'], 'none');
  assert.equal(rows['audio for another video'], null);
});

test('lookahead debug info shows the ad in the Titl tab', () => {
  const now = 100_000;
  const base = { startedAt: now - 60_000, videoId: 'abc', scoutStates: 1, scoutAt: now, audioBlocks: 0, audioSec: 0, audioAt: null, transcriber: {}, ads: 2, adMs: 15_000, scoutOpens: 1 };
  const rows = (info) => Object.fromEntries(describeLookahead({ status: 'running', mode: 'lookahead' }, { ...base, ...info }, now));
  const playing = rows({ adAt: now - 12_300, ad: { playing: true, skippable: true, shown: true, noAdStates: 0 } });
  assert.equal(playing['scout ad now'], 'playing, for 12.3 s, skippable, Titl tab open');
  assert.equal(playing['scout ads seen'], '2, 15.0 s in all, Titl tab opened 1 times');
  assert.equal(rows({ ad: { playing: false, skippable: false, shown: false, noAdStates: 4 } })['scout ad now'], 'none');
  assert.equal(rows({ ad: { playing: false, skippable: false, shown: true, noAdStates: 1 } })['scout ad now'], 'none, Titl tab still open');
  assert.equal(rows({ ads: undefined })['scout ads seen'], null);
});

test('the Serbian model is offered only with small, sr or hr, and the model missing', () => {
  const small = { version: '0.1.21', model: '/m/ggml-small.bin', serbian_model: null };
  assert.deepEqual(serbianOffer(small, SERBIAN), { show: true, model: 'not downloaded', reason: 'shown' });
  assert.equal(serbianOffer(small, CROATIAN).show, true);
  assert.deepEqual(serbianOffer(small, 'en'), { show: false, model: 'not downloaded', reason: 'hidden: spoken language is en, not sr or hr' });
  assert.deepEqual(serbianOffer({ ...small, serbian_model: '/m/sr.bin' }, SERBIAN), { show: false, model: '/m/sr.bin', reason: 'hidden: already downloaded' });
  const turbo = serbianOffer({ version: '0.1.21', model: '/m/ggml-large-v3-turbo.bin' }, SERBIAN);
  assert.equal(turbo.show, false);
  assert.equal(turbo.model, 'not used with ggml-large-v3-turbo.bin (only with small)');
  assert.equal(serbianOffer({ problem: 'not installed' }, SERBIAN).reason, 'hidden: helper not installed');
  assert.equal(serbianOffer({}, SERBIAN).reason, 'hidden: helper is older than this feature');
  assert.equal(serbianOffer(null, SERBIAN).show, false);
});

test('the model shown is the one the helper picks for the spoken language', () => {
  const small = { version: '0.1.21', model: '/m/ggml-small.bin', serbian_model: '/m/ggml-small-sr-distill-v3-q8_0.bin' };
  assert.equal(modelFor(small, SERBIAN), 'small-sr-distill-v3-q8_0');
  assert.equal(modelFor(small, CROATIAN), 'small-sr-distill-v3-q8_0');
  assert.equal(modelFor(small, 'en'), 'small');
  assert.equal(modelFor(small, 'auto'), 'small');
  assert.equal(modelFor({ ...small, serbian_model: null }, SERBIAN), 'small');
  assert.equal(modelFor({ version: '0.1.21', model: 'C:\\m\\ggml-large-v3-turbo.bin' }, SERBIAN), 'large-v3-turbo');
  assert.equal(modelFor({ problem: 'not installed' }, SERBIAN), null);
  assert.equal(modelName(undefined), null);
});

test('with a GPU the Serbian model is never offered and Serbian shows the model the helper picks', () => {
  const gpu = { version: '0.1.22', gpu: true, model: '/m/ggml-small.bin', serbian_language_model: '/m/ggml-large-v3-turbo.bin' };
  assert.equal(serbianOffer(gpu, SERBIAN).show, false);
  assert.equal(serbianOffer(gpu, SERBIAN).reason, 'hidden: this machine has a GPU');
  assert.equal(modelFor(gpu, SERBIAN), 'large-v3-turbo');
  assert.equal(modelFor(gpu, 'en'), 'small');
  const cpu = { version: '0.1.22', gpu: false, model: '/m/ggml-small.bin', serbian_model: null, serbian_language_model: '/m/ggml-small.bin' };
  assert.equal(serbianOffer(cpu, SERBIAN).show, true);
});

test('the model in use comes from the running server when it was started for the shown language', () => {
  const helper = { model: '/m/ggml-small.bin', serbian_model: '/m/ggml-small-sr-distill-v3-q8_0.bin', serbian_language_model: '/m/ggml-small-sr-distill-v3-q8_0.bin' };
  const running = { status: 'running', serverModel: '/m/ggml-small.bin', serverLanguage: SERBIAN };
  assert.equal(modelInUse(helper, running, SERBIAN), 'small');
  assert.equal(modelInUse(helper, running, CROATIAN), 'small-sr-distill-v3-q8_0');
  assert.equal(modelInUse(helper, { ...running, status: 'idle' }, SERBIAN), 'small-sr-distill-v3-q8_0');
  assert.equal(modelInUse(helper, { ...running, serverModel: null }, SERBIAN), 'small-sr-distill-v3-q8_0');
  assert.equal(modelInUse(helper, null, SERBIAN), 'small-sr-distill-v3-q8_0');
});

test('helper files are shown by file name only', () => {
  assert.equal(fileName('/Users/jane/Library/Application Support/titl/ggml-base.bin'), 'ggml-base.bin');
  assert.equal(fileName('C:\\Users\\Jane Smith\\AppData\\Local\\titl\\whisper-server.exe'), 'whisper-server.exe');
  assert.equal(fileName(undefined), undefined);
});

test('extra flags show file names instead of full paths', () => {
  assert.equal(shortArgs(['-t', '8', '--vad-model', '/Users/jane/Library/Application Support/titl/models/vad.bin']), '-t 8 --vad-model vad.bin');
  assert.equal(shortArgs(['--vad-model', 'C:\\Users\\Jane\\AppData\\Local\\titl\\models\\vad.bin']), '--vad-model vad.bin');
  assert.equal(shortArgs(undefined), undefined);
});

test('debug info never includes the video id', () => {
  const now = 1_000_000;
  const rows = describeLookahead(
    { mode: MODE.LOOKAHEAD, status: 'running' },
    { startedAt: now, videoId: 'secret1', main: { time: 1, paused: false }, scout: { videoId: 'secret2', time: 2, paused: false }, scoutStates: 1, scoutAt: now, audioBlocks: 0, audioSec: 0, audioAt: null, cues: 0, seeks: 0 },
    now,
  );
  const text = formatDebugInfo([['Lookahead', rows]]);
  assert.doesNotMatch(text, /secret/);
  assert.match(text, /other video/);
});

const PAGE_NOW = 100_000;
const SESSION = {
  startedAt: PAGE_NOW - 60_000,
  videoId: 'abc',
  main: { time: 901.77, paused: true, ad: false },
  scout: { videoId: 'abc', time: 904.2, paused: true, ad: false },
  scoutStates: 1,
  scoutAt: PAGE_NOW,
  audioBlocks: 1,
  audioSec: 1,
  audioAt: PAGE_NOW,
  transcriber: {},
  coveredTo: 903.8,
  cues: 120,
  seeks: 1,
  sentToPage: { mainTime: 901.77, coveredTo: 903.8, holdMs: 0, at: PAGE_NOW - 4500 },
};
const PAGE = {
  waiting: false,
  ranOut: false,
  skipTranslationWait: false,
  resumingByUs: false,
  checkOnPlay: false,
  ready: true,
  readyBy: 'lastPart',
  time: 901.77,
  coveredTo: 903.8,
  transcribedAhead: 2.03,
  range: [880, 903.8],
  ranges: 2,
  holdLeftMs: 0,
  holdMs: 0,
  lastCuesAgoMs: 4200,
  cuesMessages: 37,
  playOnFrom: null,
  failedAgoMs: null,
  errorShown: false,
  stallShown: false,
  pressedAgoMs: null,
  minLeadSec: 5,
  duration: 904.24,
  seeking: false,
  readyState: 4,
  hidden: false,
  translationPending: false,
  at: PAGE_NOW - 300,
};
const pageRows = (page, info = {}) => Object.fromEntries(describeLookahead({ status: 'running', mode: MODE.LOOKAHEAD }, { ...SESSION, page, ...info }, PAGE_NOW));

test('lookahead debug info shows the page wait next to what the session sent', () => {
  const rows = pageRows(PAGE);
  assert.equal(rows['subtitles ready ahead'], '2.0 s');
  assert.equal(rows['subtitles last sent to page'], 'covered to 903.8 s at 901.8 s, hold 0.0 s, 4.5 s ago');
  assert.equal(rows['page wait'], 'not waiting, ready: covered to the last part (reported 0.3 s ago)');
  assert.equal(rows['page covered to'], '903.8 s (2.0 s ahead), range 880.0 s to 903.8 s, 2 ranges, video ends at 904.2 s');
  assert.equal(rows['page hold'], null);
  assert.equal(rows['page cues'], '37 messages, last 4.5 s ago');
  assert.equal(rows['page notes'], '');
  assert.equal(pageRows({ ...PAGE, readyBy: 'end' })['page wait'], 'not waiting, ready: at the end of the video (reported 0.3 s ago)');
  assert.equal(pageRows({ ...PAGE, readyBy: 'lead' })['page wait'], 'not waiting, ready: covered at least 5 s ahead (reported 0.3 s ago)');
  assert.doesNotMatch(formatDebugInfo([['Lookahead', describeLookahead({ status: 'running', mode: MODE.LOOKAHEAD }, { ...SESSION, page: PAGE }, PAGE_NOW)]]), /page notes|page hold/);
});

test('a page stuck waiting that sees less than the session says so', () => {
  const stuck = { ...PAGE, waiting: true, ready: false, readyBy: null, coveredTo: 901.77, translationPending: true, pressedAgoMs: 4600, hidden: true };
  const rows = pageRows(stuck);
  assert.equal(rows['page wait'], 'waiting for subtitles, ready: no, needs 5 s ahead or cover to the last part (reported 0.3 s ago)');
  assert.equal(rows['page covered to'], '901.8 s (0.0 s ahead), transcribed 2.0 s ahead, range 880.0 s to 903.8 s, 2 ranges, video ends at 904.2 s, differs from the session (903.8 s)');
  assert.equal(rows['page notes'], 'translation pending, last press 4.9 s ago, tab hidden');
  const held = pageRows({ ...stuck, ranOut: true, translationPending: false, coveredTo: null, range: null, transcribedAhead: -1, holdLeftMs: 1500, holdMs: 2000, skipTranslationWait: true, playOnFrom: 900, failedAgoMs: 6000, stallShown: true, readyState: 1, pressedAgoMs: null, hidden: false });
  assert.equal(held['page wait'], 'waiting, ran out, ready: no, needs 5 s ahead or cover to the last part (reported 0.3 s ago)');
  assert.equal(held['page covered to'], 'none, no range at this time, 2 ranges, video ends at 904.2 s, differs from the session (903.8 s)');
  assert.equal(held['page hold'], '1.5 s left when reported, last asked 2.0 s');
  assert.equal(held['page notes'], 'translation wait skipped, playing on from 900.0 s, stall notice shown, failure 6.3 s ago, video not loaded (readyState 1)');
  assert.match(pageRows({ ...PAGE, coveredTo: 903.4 })['page covered to'], /2 ranges, video ends at 904\.2 s$/);
  assert.match(pageRows(PAGE, { coveredTo: null })['page covered to'], /differs from the session \(none\)$/);
});

test('an older page that sends no wait is reported as such', () => {
  const rows = pageRows(undefined, { page: null, sentToPage: null });
  assert.equal(rows['page wait'], 'not reported (old page script?)');
  assert.equal(rows['subtitles last sent to page'], null);
  for (const key of ['page covered to', 'page hold', 'page cues', 'page notes']) assert.equal(rows[key], null);
});
