import { HELPER_MISSING, HELPER_STOPPED_PREFIX, START_FAILURES } from './server.js';
import { HELPER } from './helper.js';
import { CPU_MIN_RATIO, GPU_MAX_RATIO, browserFromBrands, browserName } from './debug.js';
import { DIAGNOSTIC_PARAMS } from './diagnostic-params.js';
import { GPU_BACKEND, HELPER_FIELDS, browserMemory, cpuWithThreads } from './hardware.js';
import { GAVE_UP_KEYS, MINUTE_MS, PERCENT, WAIT_KEYS, addCounts, capped, count, speedParam } from './quality.js';

export { DIAGNOSTIC_PARAMS };

export const DIAGNOSTICS_KEY = 'diagnostics';

export const ERROR_CODE = Object.freeze({
  NONE: 'none',
  HELPER_MISSING: 'helper-missing',
  HELPER_FORBIDDEN: 'helper-forbidden',
  HELPER_LAUNCH_FAILED: 'helper-launch-failed',
  HELPER_CRASHED: 'helper-crashed',
  HELPER_DISCONNECTED: 'helper-disconnected',
  HELPER_SILENT: 'helper-silent',
  HELPER_NOT_SET_UP: 'helper-not-set-up',
  HELPER_FILES: 'helper-files',
  NO_FREE_PORT: 'no-free-port',
  WHISPER_MISSING: 'whisper-missing',
  WHISPER_START_FAILED: 'whisper-start-failed',
  WHISPER_UNREACHABLE: 'whisper-unreachable',
  WHISPER_FAILED: 'whisper-failed',
  PAGE_UNAVAILABLE: 'page-unavailable',
  CAPTURE_FAILED: 'capture-failed',
  MODEL_API_FAILED: 'model-api-failed',
  TRANSLATOR_UNAVAILABLE: 'translator-unavailable',
  SCOUT_NOT_LOADED: 'scout-not-loaded',
  SCOUT_PAUSED: 'scout-paused',
  SCOUT_NO_AUDIO: 'scout-no-audio',
  AUDIO_SILENT: 'audio-silent',
  WHISPER_NO_TEXT: 'whisper-no-text',
  WHISPER_SLOW: 'whisper-slow',
  WORKER_RESTARTED: 'worker-restarted',
  WATCH_STUCK_WAIT: 'watch-stuck-wait',
  WATCH_SCOUT_STALLED_END: 'watch-scout-stalled-end',
  WATCH_SEEK_IGNORED: 'watch-seek-ignored',
  WATCH_SEEK_STORM: 'watch-seek-storm',
  WATCH_COVERAGE_MISMATCH: 'watch-coverage-mismatch',
  OTHER: 'other',
});

export const SOURCE = Object.freeze({
  START: 'start',
  RESTART: 'restart',
  TRANSLATION: 'translation',
  LLM: 'llm-translate',
  SCOUT_CAPTURE: 'scout capture',
  WHISPER_REQUEST: 'whisper request',
  LIVE: 'live transcription',
  LOOKAHEAD: 'lookahead',
});

export const WATCH_CODES = Object.freeze([
  ERROR_CODE.WATCH_STUCK_WAIT,
  ERROR_CODE.WATCH_SCOUT_STALLED_END,
  ERROR_CODE.WATCH_SEEK_IGNORED,
  ERROR_CODE.WATCH_SEEK_STORM,
  ERROR_CODE.WATCH_COVERAGE_MISMATCH,
]);

const WATCH_PREFIX = 'watch-';
const HARDWARE_PARAMS = Object.freeze(['cpu', 'ram', 'gpu', 'gpuv', 'vram', 'model', 'osv']);
const HARDWARE_VALUE = /^[\w.-]{1,24}$/;

export const CLEARED = Symbol('cleared');

export const BACKEND = Object.freeze({ GPU: 'gpu', CPU: 'cpu', UNCLEAR: 'unclear' });
export const REACHED = Object.freeze({ YES: 'yes', NO: 'no' });
export const NO_EXIT = ERROR_CODE.NONE;

const START_SOURCES = new Set([SOURCE.START, SOURCE.RESTART]);
export const TRANSLATION_SOURCE_LIST = Object.freeze([SOURCE.TRANSLATION, SOURCE.LLM]);
const TRANSLATION_SOURCES = new Set(TRANSLATION_SOURCE_LIST);

const HELPER_CODES = new Set([
  ERROR_CODE.HELPER_MISSING,
  ERROR_CODE.HELPER_FORBIDDEN,
  ERROR_CODE.HELPER_LAUNCH_FAILED,
  ERROR_CODE.HELPER_CRASHED,
  ERROR_CODE.HELPER_DISCONNECTED,
  ERROR_CODE.HELPER_SILENT,
]);

const LOOKAHEAD_CODES = new Set([
  ERROR_CODE.SCOUT_NOT_LOADED,
  ERROR_CODE.SCOUT_PAUSED,
  ERROR_CODE.SCOUT_NO_AUDIO,
  ERROR_CODE.AUDIO_SILENT,
  ERROR_CODE.WHISPER_NO_TEXT,
  ERROR_CODE.WHISPER_SLOW,
  ERROR_CODE.WORKER_RESTARTED,
  ERROR_CODE.WATCH_STUCK_WAIT,
  ERROR_CODE.WATCH_SCOUT_STALLED_END,
  ERROR_CODE.WATCH_SEEK_IGNORED,
  ERROR_CODE.WATCH_SEEK_STORM,
  ERROR_CODE.WATCH_COVERAGE_MISMATCH,
]);

const SOURCE_CODES = {
  [SOURCE.TRANSLATION]: ERROR_CODE.TRANSLATOR_UNAVAILABLE,
  [SOURCE.LLM]: ERROR_CODE.MODEL_API_FAILED,
  [SOURCE.SCOUT_CAPTURE]: ERROR_CODE.CAPTURE_FAILED,
};

export const HELPER_MESSAGES = Object.freeze({
  NOT_INSTALLED: 'not installed: run',
  CANNOT_OPEN: 'cannot open ',
  NO_FREE_PORT: 'no free port',
  CANNOT_START: 'cannot start ',
  COULD_NOT_START: 'whisper-server could not start',
  EXITED: 'whisper-server exited (',
});

const RULES = [
  [(m) => m === HELPER_MISSING, ERROR_CODE.HELPER_MISSING],
  [(m) => /native messaging host is forbidden/i.test(m), ERROR_CODE.HELPER_FORBIDDEN],
  [(m) => /failed to start native messaging host/i.test(m), ERROR_CODE.HELPER_LAUNCH_FAILED],
  [(m) => /native host has exited/i.test(m), ERROR_CODE.HELPER_CRASHED],
  [(m) => m.startsWith(HELPER_STOPPED_PREFIX), ERROR_CODE.HELPER_DISCONNECTED],
  [(m) => m.startsWith(HELPER_MESSAGES.NOT_INSTALLED) || /config\.json: /.test(m), ERROR_CODE.HELPER_NOT_SET_UP],
  [(m) => m.startsWith(HELPER_MESSAGES.CANNOT_OPEN), ERROR_CODE.HELPER_FILES],
  [(m) => m.startsWith(HELPER_MESSAGES.NO_FREE_PORT), ERROR_CODE.NO_FREE_PORT],
  [(m) => m.startsWith(HELPER_MESSAGES.CANNOT_START), ERROR_CODE.WHISPER_MISSING],
  [(m) => [HELPER_MESSAGES.COULD_NOT_START, HELPER_MESSAGES.EXITED, ...Object.values(START_FAILURES)].some((text) => m.startsWith(text)), ERROR_CODE.WHISPER_START_FAILED],
  [(m) => m.startsWith('Cannot reach whisper-server'), ERROR_CODE.WHISPER_UNREACHABLE],
  [(m) => m.startsWith('whisper-server'), ERROR_CODE.WHISPER_FAILED],
  [(m) => /cannot access contents of the page|receiving end does not exist|cannot access a chrome/i.test(m), ERROR_CODE.PAGE_UNAVAILABLE],
  [(m) => /cannot be captured|cannot capture|tab capture|audio capture|tabCapture/i.test(m), ERROR_CODE.CAPTURE_FAILED],
];

export function errorCode(source, message) {
  const text = String(message ?? '');
  if (!text) return null;
  if (source === SOURCE.LOOKAHEAD && LOOKAHEAD_CODES.has(text)) return text;
  return SOURCE_CODES[source] ?? RULES.find(([matches]) => matches(text))?.[1] ?? ERROR_CODE.OTHER;
}

export function exitCode(message) {
  const match = String(message ?? '').match(/whisper-server exited \((?:exit code|exit status): (0x[0-9a-f]{1,8}|-?\d{1,10})\)/i);
  return match ? match[1].toLowerCase() : null;
}

export function helperStatusCode(state, error) {
  if (state === HELPER.MISSING) return ERROR_CODE.HELPER_MISSING;
  if (state === HELPER.FORBIDDEN) return ERROR_CODE.HELPER_FORBIDDEN;
  if (state === HELPER.SILENT) return ERROR_CODE.HELPER_SILENT;
  if (state === HELPER.BROKEN) return errorCode(SOURCE.START, `${HELPER_STOPPED_PREFIX}${error ?? ''}`);
  return null;
}

export function backendFrom(timing) {
  if (!timing?.audioSec) return null;
  const ratio = timing.requestMs / 1000 / timing.audioSec;
  if (ratio <= GPU_MAX_RATIO) return BACKEND.GPU;
  if (ratio >= CPU_MIN_RATIO) return BACKEND.CPU;
  return BACKEND.UNCLEAR;
}

export function helperBackend(info) {
  if (typeof info?.gpu !== 'boolean') return null;
  return info.gpu ? BACKEND.GPU : BACKEND.CPU;
}

const BROWSERS = new Set(['chrome', 'edge', 'opera', 'brave', 'chromium']);

export function browserVersion(navigatorLike) {
  const name = browserFromBrands(navigatorLike?.userAgentData?.brands) ?? browserName(navigatorLike?.userAgent ?? '');
  const match = String(name ?? '').match(/^(\w+) (\d+)/);
  const browser = match?.[1].toLowerCase();
  return BROWSERS.has(browser) ? `${browser}-${match[2]}` : null;
}

export function seedDiagnostics(version, rating, settings) {
  const usedHelper = (rating?.sessions ?? 0) > 0 && settings?.autoStartServer !== false;
  return { since: version, ...(usedHelper ? { helper: REACHED.YES } : {}) };
}

const present = (value) => value != null;

const isCounts = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function watchParam(watches) {
  if (!isCounts(watches)) return null;
  const fired = WATCH_CODES.filter((code) => capped(watches[code]) > 0).map((code) => `${code.slice(WATCH_PREFIX.length)}.${capped(watches[code])}`);
  return fired.length ? fired.join(',') : null;
}

const countsParam = (counts, keys) => (isCounts(counts) ? Object.values(keys).map((key) => capped(counts[key])).join('.') : null);

const minutesParam = (ms) => (Number.isFinite(ms) ? String(capped(ms / MINUTE_MS)) : null);

function coverParam(d) {
  const played = count(d.playedMs);
  if (played === 0) return null;
  return String(Math.min(PERCENT, Math.round((PERCENT * count(d.coveredMs)) / played)));
}

const hardwareParam = (value) => (typeof value === 'string' && HARDWARE_VALUE.test(value) ? value : null);

export function diagnosticParams(stored, browser) {
  const d = stored ?? {};
  const params = {
    since: d.since,
    helper: d.helper,
    starts: present(d.starts) ? String(d.starts) : null,
    shown: present(d.shown) ? String(d.shown) : null,
    start: d.startError ?? ERROR_CODE.NONE,
    error: d.error ?? ERROR_CODE.NONE,
    translation: d.translationError === ERROR_CODE.NONE ? null : d.translationError,
    exit: d.exit === NO_EXIT ? null : d.exit,
    backend: d.backend,
    mode: d.mode,
    browser,
    watch: watchParam(d.watches),
    waits: countsParam(d.waits, WAIT_KEYS),
    gaveup: countsParam(d.gaveUp, GAVE_UP_KEYS),
    cover: coverParam(d),
    speed: speedParam(d.speed),
    watched: minutesParam(d.watchedMs),
    last: minutesParam(d.lastMs),
    trfail: Number.isFinite(d.trfail) ? String(capped(d.trfail)) : null,
    ...Object.fromEntries(HARDWARE_PARAMS.map((key) => [key, hardwareParam(d[key])])),
    vram: d.gpu === GPU_BACKEND.NONE ? null : hardwareParam(d.vram),
  };
  return Object.fromEntries(DIAGNOSTIC_PARAMS.filter((key) => present(params[key])).map((key) => [key, params[key]]));
}

export const isStartSource = (source) => START_SOURCES.has(source);
export const isTranslationSource = (source) => TRANSLATION_SOURCES.has(source);

const sum = (a, b) => count(a) + count(b);

export const changes = Object.freeze({
  started: (d) => ({ starts: (d.starts ?? 0) + 1 }),
  helperReplied: (d) => ({ helper: REACHED.YES, ...(HELPER_CODES.has(d.startError) ? { startError: ERROR_CODE.NONE } : {}) }),
  helperFailed: (code) => (d) => ({ helper: d.helper ?? REACHED.NO, startError: code }),
  startFailed: (code, exit) => (d) => ({
    startError: code,
    exit: exit ?? NO_EXIT,
    ...(HELPER_CODES.has(code) ? { helper: d.helper ?? REACHED.NO } : {}),
  }),
  sessionStarted: () => ({ translationError: ERROR_CODE.NONE }),
  running: (mode) => () => ({ startError: ERROR_CODE.NONE, exit: NO_EXIT, mode }),
  sessionError: (source, code) => () => (TRANSLATION_SOURCES.has(source) ? { translationError: code } : { error: code }),
  firstSubtitles: (d) => ({ shown: (d.shown ?? 0) + 1, error: ERROR_CODE.NONE }),
  backend: (backend, exact) => (d) => (d.backendExact && !exact ? {} : { backend, backendExact: exact }),
  quality: (delta) => (d) => ({
    watches: addCounts(d.watches, delta.watches),
    waits: addCounts(d.waits, delta.waits),
    gaveUp: addCounts(d.gaveUp, delta.gaveUp),
    playedMs: sum(d.playedMs, delta.playedMs),
    coveredMs: sum(d.coveredMs, delta.coveredMs),
    watchedMs: sum(d.watchedMs, delta.watchedMs),
    trfail: sum(d.trfail, delta.trfail),
    speed: delta.speed,
    lastMs: delta.lastMs,
  }),
  helperHardware: (fields, fallback = {}) => (d) => {
    const kept = { ram: browserMemory(d.ram) };
    const answer = { ...fields, cpu: cpuWithThreads(fields.cpu, fallback.cpu, d.cpu) };
    return Object.fromEntries(HELPER_FIELDS.map((key) => [key, answer[key] ?? fallback[key] ?? kept[key] ?? CLEARED]));
  },
  model: (name) => () => ({ model: name ?? CLEARED }),
  browserHardware: ({ osv, ...fallback }) => (d) => ({
    osv,
    ...Object.fromEntries(Object.entries(fallback).filter(([key]) => d[key] == null)),
  }),
});

export function mergeDiagnostics(stored, patch) {
  const next = { ...stored };
  for (const [key, value] of Object.entries(patch)) {
    if (value === CLEARED) delete next[key];
    else if (value != null) next[key] = value;
  }
  return next;
}

export function sameDiagnostics(a, b) {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].every((key) => a?.[key] === b?.[key]);
}

export async function loadDiagnostics() {
  return (await chrome.storage.local.get(DIAGNOSTICS_KEY))[DIAGNOSTICS_KEY];
}

async function apply(change, seed, onChange) {
  const current = await loadDiagnostics();
  const stored = current ?? (await seed());
  const next = mergeDiagnostics(stored, typeof change === 'function' ? change(stored) : change);
  if (sameDiagnostics(current, next)) return;
  await chrome.storage.local.set({ [DIAGNOSTICS_KEY]: next });
  await onChange(next);
}

let writes = Promise.resolve();

export function recordDiagnostics(change, { seed, onChange }) {
  writes = writes.then(() => apply(change, seed, onChange)).catch(() => {});
  return writes;
}

export function diagnosticsSettled() {
  return writes;
}
