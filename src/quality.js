import { EVENT, WAIT_END } from './events.js';

export const DIAGNOSTICS_FLUSH_MS = 60_000;
export const WAIT_LONG_MS = 10_000;
export const WAIT_VERY_LONG_MS = 30_000;
export const PLAY_GAP_MAX_MS = 5_000;
export const SPEED_WINDOW = 15;
export const SPEED_DIGITS = 2;
export const SPEED_MIN = 0.001;
export const SPEED_MAX = 99;
export const MINUTE_MS = 60_000;
export const COUNT_MAX = 999_999;
export const PERCENT = 100;

export const WAIT_KEYS = Object.freeze({ TOTAL: 'total', LONG: 'long', VERY_LONG: 'veryLong' });
export const GAVE_UP_KEYS = Object.freeze({ USER: 'user', STOP: 'stop' });

const MS_KEYS = Object.freeze(['playedMs', 'coveredMs', 'watchedMs']);

const zeros = (keys) => Object.fromEntries(Object.values(keys).map((key) => [key, 0]));

export const count = (value) => (Number.isFinite(value) && value > 0 ? value : 0);

export function addCounts(stored, delta) {
  const base = stored !== null && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  const keys = new Set([...Object.keys(base), ...Object.keys(delta ?? {})]);
  return Object.fromEntries([...keys].map((key) => [key, count(base[key]) + count(delta?.[key])]));
}

export function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function speedRatio(timing) {
  const audioSec = timing?.audioSec;
  const requestMs = timing?.requestMs;
  if (!Number.isFinite(audioSec) || audioSec <= 0 || !Number.isFinite(requestMs) || requestMs < 0) return null;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, requestMs / 1000 / audioSec));
}

export function speedParam(speed) {
  if (!Number.isFinite(speed) || speed <= 0) return null;
  return String(Number(Math.min(SPEED_MAX, Math.max(SPEED_MIN, speed)).toPrecision(SPEED_DIGITS)));
}

export const capped = (value) => Math.min(COUNT_MAX, Math.round(count(value)));

export class QualityCounter {
  constructor(now = Date.now()) {
    this.flushedAt = now;
    this.speeds = [];
    this.session = null;
    this.openWait = null;
    this.lastPlay = null;
    this.lastMs = 0;
    this.clear();
  }

  clear() {
    this.watches = {};
    this.waits = zeros(WAIT_KEYS);
    this.gaveUp = zeros(GAVE_UP_KEYS);
    this.playedMs = 0;
    this.coveredMs = 0;
    this.watchedMs = 0;
    this.trfail = 0;
    this.speedChanged = false;
    this.lastChanged = false;
  }

  get running() {
    return this.session !== null;
  }

  run(startedAt, now = Date.now()) {
    this.endWait(now, null);
    this.lastPlay = null;
    if (this.session !== null) return;
    this.session = { startedAt: Number.isFinite(startedAt) ? startedAt : now, markAt: now };
  }

  stop(now = Date.now()) {
    this.endWait(now, null);
    this.lastPlay = null;
    if (this.session === null) return;
    this.countRunning(now);
    this.session = null;
  }

  userStopped(now = Date.now()) {
    if (this.openWait === null) return;
    this.endWait(now, GAVE_UP_KEYS.STOP);
  }

  watch(code) {
    this.watches[code] = (this.watches[code] ?? 0) + 1;
  }

  translationFailed() {
    this.trfail += 1;
  }

  timing(timing) {
    const ratio = speedRatio(timing);
    if (ratio === null) return;
    this.speeds.push(ratio);
    if (this.speeds.length > SPEED_WINDOW) this.speeds.shift();
    this.speedChanged = true;
  }

  page({ events, sentAt, wait }, now, playing, covered) {
    if (Array.isArray(events) && Number.isFinite(sentAt)) {
      for (const event of events) this.pageEvent(event, now - sentAt);
    }
    if (this.openWait !== null && wait && wait.waiting === false) this.endWait(now, null);
    if (this.lastPlay !== null) {
      const elapsed = Math.min(PLAY_GAP_MAX_MS, Math.max(0, now - this.lastPlay.at));
      this.playedMs += elapsed;
      if (this.lastPlay.covered) this.coveredMs += elapsed;
    }
    this.lastPlay = playing ? { at: now, covered } : null;
  }

  pageEvent(event, offset) {
    if (!Number.isFinite(event?.at)) return;
    const at = event.at + offset;
    if (event.type === EVENT.WAIT_START) {
      this.endWait(at, null);
      this.openWait = at;
    } else if (event.type === EVENT.WAIT_END) {
      this.endWait(at, event.why === WAIT_END.USER ? GAVE_UP_KEYS.USER : null);
    }
  }

  endWait(at, gaveUp) {
    if (this.openWait === null) return;
    const waitedMs = at - this.openWait;
    this.openWait = null;
    this.waits[WAIT_KEYS.TOTAL] += 1;
    if (waitedMs > WAIT_LONG_MS) this.waits[WAIT_KEYS.LONG] += 1;
    if (waitedMs > WAIT_VERY_LONG_MS) this.waits[WAIT_KEYS.VERY_LONG] += 1;
    if (gaveUp !== null) this.gaveUp[gaveUp] += 1;
  }

  countRunning(now) {
    const { session } = this;
    this.watchedMs += Math.max(0, now - session.markAt);
    session.markAt = now;
    this.lastMs = Math.max(0, now - session.startedAt);
    this.lastChanged = true;
  }

  flushDelay(now = Date.now()) {
    return Math.max(0, this.flushedAt + DIAGNOSTICS_FLUSH_MS - now);
  }

  take(now = Date.now()) {
    if (this.session !== null) this.countRunning(now);
    this.flushedAt = now;
    const counted = [...Object.values(this.waits), ...Object.values(this.gaveUp), ...Object.values(this.watches), this.trfail, ...MS_KEYS.map((key) => this[key])];
    const changed = counted.some((value) => value > 0) || this.speedChanged || this.lastChanged;
    const delta = changed
      ? {
          watches: this.watches,
          waits: this.waits,
          gaveUp: this.gaveUp,
          playedMs: this.playedMs,
          coveredMs: this.coveredMs,
          watchedMs: this.watchedMs,
          trfail: this.trfail,
          speed: this.speedChanged ? median(this.speeds) : null,
          lastMs: this.lastChanged ? this.lastMs : null,
        }
      : null;
    this.clear();
    return delta;
  }
}

export class FlushTimer {
  constructor(flush, { delay, timers = globalThis }) {
    this.flush = flush;
    this.delay = delay;
    this.timers = timers;
    this.timer = null;
  }

  poke() {
    if (this.timer !== null) return;
    this.timer = this.timers.setTimeout(() => this.now(), this.delay());
    this.timer?.unref?.();
  }

  now() {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
    return this.flush();
  }
}
