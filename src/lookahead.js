import { rms } from './audio.js';
import { Coverage } from './coverage.js';
import { Pace, SAMPLE_RATE, transcribe } from './whisper.js';
import { Transcript, applyScript, cleanText, splitCue, translationSource } from './text.js';
import { LanguageLock } from './detect.js';
import { SERBIAN, scriptFor } from './settings.js';
import { ERROR_CODE, SOURCE } from './diagnostics.js';

const TAIL_SEC = 1;
const RESUME_LEAD_MARGIN_SEC = 10;
const SEEK_TOLERANCE_SEC = 2;
const MIN_WINDOW_SEC = 0.3;
const JOIN_TOLERANCE_SEC = 1;
const SCOUT_BEHIND_SEC = 1;
const SCOUT_AHEAD_MARGIN_SEC = 10;
const SEEK_HOLD_MS = 1500;

export const NEXT_CUES_MARGIN_SEC = 1;
export const REQUESTS_AHEAD = 2;
export const MAX_RESUME_HOLD_SEC = 6;
export const RUN_OUT_HOLD_SEC = 1;
export const END_SETTLE_MS = 1500;
export const BUFFER_WINDOWS = 2;
export const BUFFER_PAUSE_MARGIN_SEC = 4;
export const BUFFER_PAUSE_MIN_MS = 2000;
export const RETRY_DELAY_MS = 3000;
export const SLOW_REQUESTS = 3;
export const SLOW_RATIO = 1;
export const SLOW_CLEAR_RATIO = 0.9;

export const SCOUT_AD_REFRESH_MS = 5000;
export const SCOUT_AD_END_STATES = 2;
export const HIDE_SCOUT_ATTEMPTS = 4;
export const HIDE_SCOUT_RETRY_MS = 150;
export const NO_AUDIO_LIMIT_MS = 20000;
export const NO_SPEECH_LIMIT_SEC = 30;
export const SCOUT_SILENT_MS = 12000;
export const WATCH_GAP_MS = 60000;

export const NOTICE = Object.freeze({
  SCOUT_NOT_LOADED: 'scoutNotLoaded',
  SCOUT_PAUSED: 'scoutNotPlaying',
  SCOUT_NO_AUDIO: 'scoutNoSound',
  NO_SPEECH: 'noSpeechYet',
});

const STALL_NOTICES = Object.freeze({
  [ERROR_CODE.SCOUT_NOT_LOADED]: NOTICE.SCOUT_NOT_LOADED,
  [ERROR_CODE.SCOUT_PAUSED]: NOTICE.SCOUT_PAUSED,
  [ERROR_CODE.SCOUT_NO_AUDIO]: NOTICE.SCOUT_NO_AUDIO,
  [ERROR_CODE.CAPTURE_FAILED]: NOTICE.SCOUT_NO_AUDIO,
});

export class SpeedCheck {
  constructor() {
    this.warmedUp = false;
    this.requests = [];
    this.slow = false;
  }

  record(request, rate) {
    const conclusive = request.fullWindow || request.tookSec <= (request.videoSec / rate) * SLOW_CLEAR_RATIO;
    if (this.warmedUp && conclusive) this.requests = [...this.requests, request].slice(-SLOW_REQUESTS);
    this.warmedUp = true;
  }

  update(rate) {
    if (this.requests.length < SLOW_REQUESTS) return this.slow;
    const took = this.requests.reduce((sum, { tookSec }) => sum + tookSec, 0);
    const covered = this.requests.reduce((sum, { videoSec }) => sum + videoSec, 0) / rate;
    this.slow = took > covered * (this.slow ? SLOW_CLEAR_RATIO : SLOW_RATIO);
    return this.slow;
  }
}

export class LookaheadTranscriber {
  constructor(config, { transcribe: request, onCues, onError, onLanguage = () => {}, onRequest = () => {}, neededFrom = () => null }) {
    this.config = config;
    this.transcribe = request;
    this.onCues = onCues;
    this.onError = onError;
    this.onLanguage = onLanguage;
    this.onRequest = onRequest;
    this.neededFrom = neededFrom;
    this.lock = new LanguageLock(config.language);
    this.tookSec = 0;
    this.committedSec = 0;
    this.stats = { requests: 0, failures: 0, silent: 0, lastError: null, lastErrorAt: null };
    this.reset();
  }

  reset() {
    this.blocks = [];
    this.commitT = null;
    this.final = false;
    this.retryAt = null;
    this.transcript = new Transcript();
    this.gen = (this.gen ?? 0) + 1;
  }

  addAudio({ t0, rate, samples }) {
    const t1 = t0 + (samples.length / SAMPLE_RATE) * rate;
    if (this.commitT === null || this.leavesGap(t0) || t0 < this.commitT - JOIN_TOLERANCE_SEC) {
      const { retryAt } = this;
      this.reset();
      this.retryAt = retryAt;
      this.commitT = t0;
    } else if (t1 <= this.end()) {
      return;
    }
    this.blocks.push({ t0, t1, rate, samples });
    this.final = false;
    this.pump();
  }

  finish() {
    if (this.final) return;
    this.final = true;
    this.pump();
  }

  async pump() {
    this.wake = true;
    if (this.busy || (this.retryAt !== null && Date.now() < this.retryAt)) return;
    this.retryAt = null;
    this.busy = true;
    try {
      while (this.wake) {
        this.wake = false;
        while (await this.step());
      }
    } finally {
      this.busy = false;
    }
  }

  retry() {
    if (this.retryAt !== null) this.pump();
  }

  async step() {
    if (!this.blocks.length) return false;
    const { rate } = this.blocks[0];
    const rateChange = this.blocks.findIndex((b) => b.rate !== rate);
    const last = this.blocks.at(rateChange < 0 ? -1 : rateChange - 1);
    const closed = this.final || rateChange > 0;
    const ws = this.commitT;
    const available = last.t1 - ws;
    const gen = this.gen;
    const needed = this.config.lookaheadWindowSec * rate;
    if (rateChange > 0 && available < MIN_WINDOW_SEC) {
      this.commit(gen, ws, last.t1, [], false);
      return true;
    }
    if (available < (closed ? MIN_WINDOW_SEC : needed)) return false;

    const we = ws + Math.min(available, this.config.maxWindowSec * rate);
    if (this.skipWatched(we, rate)) return true;
    const isLast = closed && we >= last.t1;
    const samples = this.extract(ws, we, rate);

    if (rms(samples) < this.config.silenceRms) {
      this.stats.silent++;
      this.commit(gen, ws, we, [], false);
      return true;
    }

    let result;
    const startedAt = Date.now();
    this.stats.requests++;
    try {
      result = await this.transcribe(samples, this.lock.request);
    } catch (err) {
      this.stats.failures++;
      this.stats.lastError = err.message;
      this.stats.lastErrorAt = Date.now();
      this.retryAt = Date.now() + RETRY_DELAY_MS;
      this.wake = false;
      this.onError(err);
      return false;
    }
    this.tookSec = (Date.now() - startedAt) / 1000;
    if (gen !== this.gen) return true;
    if (this.lock.observe(result)) this.onLanguage(this.lock.current);
    const language = this.lock.current;
    const winLen = we - ws;
    const winSec = winLen / rate;
    const segments = (result.segments ?? []).map((s) => ({ ...s, start: Math.min(s.start, winSec), end: Math.min(s.end, winSec) }));

    const toVideo = (s) => ({ start: ws + s.start * rate, end: ws + s.end * rate, text: s.text });
    let accepted = segments.filter((s) => s.end * rate <= winLen - TAIL_SEC);
    let commitT = ws + (accepted.at(-1)?.end ?? 0) * rate;
    if (isLast || !accepted.length || commitT - ws < 1) {
      accepted = segments;
      commitT = we;
    }

    const cues = [];
    for (const seg of accepted.map(toVideo)) {
      const scripted = language === SERBIAN ? applyScript(seg.text, scriptFor(this.config)) : seg.text;
      const text = this.transcript.append(cleanText(scripted));
      if (!text) continue;
      for (const cue of splitCue({ ...seg, text })) {
        cues.push({ ...cue, src: translationSource(cue.text, language) });
      }
    }
    this.commit(gen, ws, commitT, cues, true);
    if (we - ws >= needed) {
      this.onRequest({
        tookSec: Math.min((Date.now() - startedAt) / 1000, this.config.requestTimeoutSec),
        videoSec: commitT - ws,
        fullWindow: we - ws >= this.config.maxWindowSec * rate,
      });
    }
    return true;
  }

  skipWatched(we, rate) {
    const needed = this.neededFrom();
    if (needed === null) return false;
    const from = Math.min(needed, this.end() - this.config.maxWindowSec * rate);
    if (from < we) return false;
    this.commitT = from;
    this.blocks = this.blocks.filter((b) => b.t1 > from);
    return true;
  }

  commit(gen, from, to, cues, asked) {
    if (gen !== this.gen) return;
    this.commitT = to;
    this.committedSec = to - from;
    this.blocks = this.blocks.filter((b) => b.t1 > to);
    this.onCues(cues, from, to, asked);
  }

  end() {
    return this.blocks.at(-1)?.t1 ?? this.commitT;
  }

  shortageSec(lead, rate) {
    let dueIn = 0;
    let shortage = -Infinity;
    for (let i = 0; i < REQUESTS_AHEAD; i++) {
      const expected = this.committedSec * i;
      const missing = this.commitT + expected + this.config.lookaheadWindowSec * rate - this.end();
      dueIn = Math.max(dueIn, missing / rate) + this.tookSec;
      shortage = Math.max(shortage, dueIn - (lead + expected) / rate);
    }
    return shortage;
  }

  drained() {
    return !this.busy && this.buffered() < MIN_WINDOW_SEC;
  }

  leavesGap(t0) {
    return this.commitT !== null && t0 > this.end() + JOIN_TOLERANCE_SEC;
  }

  startsAfter(time) {
    return this.commitT !== null && this.commitT > time + JOIN_TOLERANCE_SEC;
  }

  holds(time) {
    return this.commitT !== null && !this.startsAfter(time) && this.end() >= time - JOIN_TOLERANCE_SEC;
  }

  buffered(time = this.commitT) {
    const from = Math.max(time, this.commitT);
    return this.blocks.reduce((sum, b) => sum + Math.max(0, b.t1 - Math.max(b.t0, from)) / b.rate, 0);
  }

  extract(ws, we, rate) {
    const out = new Float32Array(Math.round(((we - ws) / rate) * SAMPLE_RATE));
    for (const b of this.blocks) {
      if (b.rate !== rate) break;
      const offset = Math.round(((b.t0 - ws) / rate) * SAMPLE_RATE);
      for (let i = Math.max(0, -offset); i < b.samples.length && offset + i < out.length; i++) {
        out[offset + i] = b.samples[i];
      }
    }
    return out;
  }
}

export function watchUrl(videoId, time) {
  return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${Math.max(0, Math.floor(time))}s`;
}

function decodeInt16Base64(data) {
  const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  const pcm = new Int16Array(bytes.buffer);
  return Float32Array.from(pcm, (v) => v / 32768);
}

export class LookaheadSession {
  constructor(mainTabId, config, { onLanguage = () => {}, onTiming = () => {}, onError = () => {}, onCues = () => {} } = {}) {
    this.mainTabId = mainTabId;
    this.config = config;
    this.scoutTabId = null;
    this.videoId = null;
    this.coverage = new Coverage();
    this.main = null;
    this.scout = null;
    this.holdUntil = 0;
    this.focusReturned = false;
    this.stopped = false;
    this.onError = onError;
    this.onCues = onCues;
    this.captureError = null;
    this.scoutAd = false;
    this.scoutAdSentAt = 0;
    this.scoutSkippable = false;
    this.scoutShown = false;
    this.noAdStates = 0;
    this.tuckPending = false;
    this.tucking = false;
    this.groupId = null;
    this.returnPending = false;
    this.returning = false;
    this.leftWhileReturning = false;
    this.mainAt = 0;
    this.watchedAt = Date.now();
    this.reportedStalls = new Set();
    this.notice = null;
    this.pausedAt = null;
    this.soughtTo = null;
    this.rejoinedAt = null;
    this.endedAt = null;
    this.speed = new SpeedCheck();
    this.slow = false;
    this.slowReported = false;
    this.restartAudioWait();
    this.resetSpeech();
    this.stats = { startedAt: Date.now(), scoutStates: 0, scoutAt: null, audioBlocks: 0, audioSec: 0, audioAt: null, otherVideoAudio: 0, seeks: 0, cues: 0, ads: 0, adAt: null, adMs: 0, scoutOpens: 0 };
    const pace = new Pace(onTiming);
    this.transcriber = new LookaheadTranscriber(config, {
      transcribe: (samples, language) => transcribe(config, samples, { verbose: true, language, pace }),
      onCues: (cues, from, to, asked) => this.emit(cues, from, to, asked),
      onLanguage,
      onRequest: (request) => {
        this.speed.record(request, this.playbackRate());
        this.updateSlow();
      },
      neededFrom: () => this.neededFrom(),
      onError: (err) => {
        this.onError(SOURCE.WHISPER_REQUEST, err);
        this.toMain({ type: 'status', error: err.message });
      },
    });
  }

  async start({ videoId, time }) {
    this.videoId = videoId;
    const main = await chrome.tabs.get(this.mainTabId);
    const tab = await chrome.tabs.create({
      url: watchUrl(videoId, time),
      windowId: main.windowId,
      index: main.index + 1,
      active: true,
    });
    this.scoutTabId = tab.id;
    this.windowId = tab.windowId;
    this.restartAudioWait();
    await chrome.tabs.update(tab.id, { muted: true });
    setTimeout(() => this.returnFocus(), 8000);
  }

  stop() {
    this.stopped = true;
    this.transcriber.reset();
    if (this.scoutTabId != null) chrome.tabs.remove(this.scoutTabId).catch(() => {});
  }

  injectScout() {
    return chrome.scripting.executeScript({ target: { tabId: this.scoutTabId }, files: ['src/scout.js'] });
  }

  async returnFocus() {
    if (this.focusReturned || this.stopped) return;
    this.focusReturned = true;
    try {
      await chrome.tabs.update(this.mainTabId, { active: true });
    } catch {
      return;
    }
    await this.tuckScout();
  }

  async hideScout() {
    const tab = await chrome.tabs.get(this.scoutTabId);
    if (this.groupId == null || tab.groupId !== this.groupId) this.groupId = await chrome.tabs.group({ tabIds: this.scoutTabId });
    await chrome.tabGroups.update(this.groupId, { title: 'Titl', color: 'grey', collapsed: true });
  }

  async tuckScout() {
    this.tuckPending = true;
    if (this.tucking) return;
    this.tucking = true;
    try {
      let failures = 0;
      while (this.tuckPending && !this.stopped && !this.scoutShown && !this.returnPending) {
        this.tuckPending = false;
        try {
          await this.hideScout();
          failures = 0;
        } catch {
          this.tuckPending = true;
          failures++;
          if (failures >= HIDE_SCOUT_ATTEMPTS) return;
          await new Promise((resolve) => {
            setTimeout(resolve, HIDE_SCOUT_RETRY_MS);
          });
        }
      }
    } finally {
      this.tucking = false;
    }
  }

  async returnToMain() {
    if (this.returning) return;
    this.scoutShown = false;
    this.returnPending = false;
    this.returning = true;
    this.leftWhileReturning = false;
    try {
      await chrome.tabs.update(this.mainTabId, { active: true });
    } catch {
      this.returning = false;
      if (this.stopped) return;
      if (this.leftWhileReturning) this.tuckScout();
      else this.returnPending = true;
      return;
    }
    this.returning = false;
    await this.tuckScout();
  }

  toMain(msg) {
    return chrome.tabs.sendMessage(this.mainTabId, msg).catch(() => {});
  }

  async showScout() {
    if (this.scoutTabId == null || !this.scoutAd) return;
    const returnWasPending = this.returnPending;
    this.scoutShown = true;
    this.focusReturned = true;
    try {
      const tab = await chrome.tabs.get(this.scoutTabId);
      if (this.groupId != null && tab.groupId === this.groupId) await chrome.tabGroups.update(this.groupId, { collapsed: false }).catch(() => {});
      await chrome.tabs.update(this.scoutTabId, { active: true });
      this.stats.scoutOpens++;
      this.returnPending = false;
    } catch (err) {
      this.scoutShown = false;
      if (!returnWasPending) {
        if (this.returning) this.leftWhileReturning = true;
        this.returnPending = false;
        this.tuckScout();
      }
      throw err;
    }
    if (!this.scoutShown) await this.returnToMain();
  }

  onTabActivated(tabId, windowId) {
    if (tabId === this.scoutTabId) return;
    if (windowId != null && this.windowId != null && windowId !== this.windowId) return;
    if (this.returning) this.leftWhileReturning = true;
    if (!this.scoutShown && !this.returnPending) return;
    this.scoutShown = false;
    this.returnPending = false;
    this.tuckScout();
  }

  command(cmd) {
    return chrome.tabs.sendMessage(this.scoutTabId, { type: 'scout-cmd', ...cmd }).catch(() => {});
  }

  hold(ms) {
    this.holdUntil = Date.now() + ms;
  }

  onScoutAudio(msg) {
    if (this.stopped) return;
    if (msg.videoId !== this.videoId) {
      this.stats.otherVideoAudio++;
      return;
    }
    const samples = decodeInt16Base64(msg.data);
    this.stats.audioBlocks++;
    this.stats.audioSec += samples.length / SAMPLE_RATE;
    this.stats.audioAt = Date.now();
    this.reportedStalls.clear();
    this.restartAudioWait();
    this.updateNotice();
    if (this.rejoin(msg.t0)) return;
    this.transcriber.addAudio({ t0: msg.t0, rate: msg.rate, samples });
  }

  neededFrom() {
    const { main } = this;
    if (!main || main.ad || (main.videoId && main.videoId !== this.videoId)) return null;
    return this.progress().target;
  }

  rejoin(t0) {
    const { transcriber } = this;
    const needed = this.neededFrom();
    if (needed === null || !transcriber.leavesGap(t0) || !transcriber.holds(needed)) return false;
    if (Date.now() < this.holdUntil) return true;
    const end = transcriber.end();
    if (this.rejoinedAt === end) return false;
    this.rejoinedAt = end;
    this.seekScout(end);
    return true;
  }

  seekScout(time) {
    this.stats.seeks++;
    this.pausedAt = null;
    this.endedAt = null;
    this.command({ seek: time, play: true });
    this.hold(SEEK_HOLD_MS);
  }

  settleScoutTab() {
    if ((this.scoutShown || this.returnPending) && this.noAdStates >= SCOUT_AD_END_STATES) this.returnToMain();
    else if (this.tuckPending) this.tuckScout();
  }

  onScoutState(state) {
    this.scout = state;
    const captureError = state.capture?.error ?? null;
    if (captureError && captureError !== this.captureError) this.onError(SOURCE.SCOUT_CAPTURE, captureError);
    this.captureError = captureError;
    const ad = state.ad && state.videoId === this.videoId;
    const skippable = ad && state.skippable;
    const now = Date.now();
    this.noAdStates = ad ? 0 : this.noAdStates + 1;
    this.settleScoutTab();
    if (ad && !this.scoutAd) {
      this.stats.ads++;
      this.stats.adAt = now;
    } else if (!ad && this.scoutAd) {
      this.stats.adMs += now - this.stats.adAt;
    }
    if (ad !== this.scoutAd || skippable !== this.scoutSkippable || (ad && now - this.scoutAdSentAt >= SCOUT_AD_REFRESH_MS)) {
      this.scoutAd = ad;
      this.scoutSkippable = skippable;
      this.scoutAdSentAt = now;
      this.toMain({ type: 'scout-ad', ad, skippable });
    }
    this.stats.scoutStates++;
    this.stats.scoutAt = Date.now();
    if (!state.paused && !state.ad) this.returnFocus();
    if (state.ended && state.videoId === this.videoId) {
      this.endedAt ??= now;
      this.transcriber.finish();
    } else {
      this.endedAt = null;
    }
    if (!this.stopped) this.transcriber.retry();
    this.steer();
    this.watchAudio();
  }

  onMainState(state) {
    const now = Date.now();
    if (this.main && this.jumped(this.main, state, now - this.mainAt)) this.restartAudioWait();
    this.main = state;
    this.mainAt = now;
    if (!this.stopped) this.transcriber.retry();
    this.updateSlow();
    this.steer();
    this.watchAudio();
  }

  jumped(before, after, elapsedMs) {
    const furthest = before.time + (elapsedMs / 1000) * Math.max(before.rate, after.rate);
    return after.time < before.time - SEEK_TOLERANCE_SEC || after.time > furthest + SEEK_TOLERANCE_SEC;
  }

  restartAudioWait() {
    this.audioWaitAt = Date.now();
    this.stall = null;
    this.stallCause = null;
    this.stallCauseAt = this.audioWaitAt;
  }

  resetSpeech() {
    this.hadCues = false;
    this.whisperAnswered = false;
    this.noSpeech = false;
  }

  progress() {
    const { main } = this;
    const target = this.coverage.endAt(main.time) ?? main.time;
    return { target, lead: target - main.time, done: Number.isFinite(main.duration) && target >= main.duration - 1 };
  }

  scoutSilent(now) {
    return this.stats.scoutAt === null || now - this.stats.scoutAt >= SCOUT_SILENT_MS;
  }

  audioNeeded(now) {
    const { main, scout, config } = this;
    if (!main || this.stopped || main.ad || this.transcriber.busy) return false;
    if (scout?.ad && !this.scoutSilent(now)) return false;
    const { target, lead, done } = this.progress();
    if (done || lead > config.maxLeadSec) return false;
    if (scout?.videoId !== this.videoId) return true;
    return !scout.ended && !(scout.paused && (lead >= config.maxLeadSec - RESUME_LEAD_MARGIN_SEC || this.bufferFull(target)));
  }

  findStallCause(now) {
    if (this.captureError) return ERROR_CODE.CAPTURE_FAILED;
    const maybeNotLoaded = this.stall === null || this.stall === ERROR_CODE.SCOUT_NOT_LOADED;
    if (maybeNotLoaded && this.scoutSilent(now)) return ERROR_CODE.SCOUT_NOT_LOADED;
    return this.scout.paused ? ERROR_CODE.SCOUT_PAUSED : ERROR_CODE.SCOUT_NO_AUDIO;
  }

  watchAudio() {
    const now = Date.now();
    if (!this.audioNeeded(now) || now - this.watchedAt > WATCH_GAP_MS) this.restartAudioWait();
    this.watchedAt = now;
    const cause = this.findStallCause(now);
    if (cause !== this.stallCause) {
      this.stallCause = cause;
      this.stallCauseAt = now;
    }
    const since = this.stall === null ? this.audioWaitAt : this.stallCauseAt;
    if (cause !== this.stall && now - since >= NO_AUDIO_LIMIT_MS) this.reportStall(cause);
    this.updateNotice();
  }

  reportStall(cause) {
    this.stall = cause;
    if (cause === ERROR_CODE.CAPTURE_FAILED || this.reportedStalls.has(cause)) return;
    this.reportedStalls.add(cause);
    this.onError(SOURCE.LOOKAHEAD, cause);
  }

  watchSpeech(cues, asked) {
    if (cues.length) {
      this.hadCues = true;
      this.noSpeech = false;
    }
    if (asked) this.whisperAnswered = true;
    if (this.hadCues || this.noSpeech || this.stopped) return;
    if (this.coverage.total() < NO_SPEECH_LIMIT_SEC) return;
    this.noSpeech = true;
    this.onError(SOURCE.LOOKAHEAD, this.whisperAnswered ? ERROR_CODE.WHISPER_NO_TEXT : ERROR_CODE.AUDIO_SILENT);
  }

  currentNotice() {
    const { main } = this;
    if (main?.ad || (main?.videoId && main.videoId !== this.videoId)) return null;
    return STALL_NOTICES[this.stall] ?? (this.noSpeech ? NOTICE.NO_SPEECH : null);
  }

  updateNotice() {
    const notice = this.currentNotice();
    if (notice === this.notice || this.stopped) return;
    this.notice = notice;
    this.toMain({ type: 'notice', notice });
  }

  playbackRate() {
    return this.main?.rate || 1;
  }

  updateSlow() {
    if (this.stopped) return;
    const slow = this.speed.update(this.playbackRate());
    if (slow === this.slow) return;
    this.slow = slow;
    this.toMain({ type: 'slow', slow });
    if (!slow || this.slowReported) return;
    this.slowReported = true;
    this.onError(SOURCE.LOOKAHEAD, ERROR_CODE.WHISPER_SLOW);
  }

  bufferFull(target) {
    const { scout, transcriber, config } = this;
    if (!transcriber.holds(target)) return false;
    const resumeBelow = config.maxWindowSec * BUFFER_WINDOWS;
    const buffered = transcriber.buffered(target);
    if (!scout.paused) return buffered >= resumeBelow + BUFFER_PAUSE_MARGIN_SEC;
    return buffered >= resumeBelow || (this.pausedAt !== null && Date.now() - this.pausedAt < BUFFER_PAUSE_MIN_MS);
  }

  audioMissing(target) {
    const { scout, transcriber, config } = this;
    if (scout.time < target - SCOUT_BEHIND_SEC) return true;
    if (this.endedAt !== null && transcriber.commitT === null) return this.soughtTo !== target;
    const capturedTo = transcriber.holds(target) ? transcriber.end() : target;
    if (scout.time > capturedTo + config.maxWindowSec * scout.rate + SCOUT_AHEAD_MARGIN_SEC) return true;
    return transcriber.startsAfter(target) && this.soughtTo !== target;
  }

  recapture(target) {
    if (this.transcriber.holds(target)) {
      this.seekScout(this.transcriber.end());
      return;
    }
    this.transcriber.reset();
    this.soughtTo = target;
    this.seekScout(target);
  }

  pauseScout() {
    this.pausedAt = Date.now();
    this.command({ pause: true });
  }

  playScout() {
    this.pausedAt = null;
    this.command({ play: true });
  }

  pauseOrPlay({ target, lead, done }) {
    const { scout, config } = this;
    const full = this.bufferFull(target);
    if (!scout.paused && (done || lead > config.maxLeadSec || full)) this.pauseScout();
    else if (scout.paused && !scout.ended && !done && !full && lead < config.maxLeadSec - RESUME_LEAD_MARGIN_SEC) this.playScout();
  }

  steerDuringMainAd() {
    const { scout, transcriber } = this;
    if (!scout || scout.paused || scout.ad || scout.videoId !== this.videoId) return;
    if (this.bufferFull(transcriber.commitT)) this.pauseScout();
  }

  debugInfo() {
    const { main, scout, coverage, transcriber } = this;
    return {
      ...this.stats,
      videoId: this.videoId,
      scoutTabId: this.scoutTabId,
      main: main && { time: main.time, paused: main.paused, ad: main.ad },
      scout: scout && { videoId: scout.videoId, time: scout.time, paused: scout.paused, ad: scout.ad, capture: scout.capture },
      ad: { playing: this.scoutAd, skippable: this.scoutSkippable, shown: this.scoutShown, noAdStates: this.noAdStates },
      coveredTo: main ? (coverage.endAt(main.time) ?? null) : null,
      transcriber: { ...transcriber.stats, buffered: transcriber.buffered() },
    };
  }

  emit(cues, from, to, asked) {
    const ranOut = this.pausedShort();
    this.coverage.add(from, to);
    this.stats.cues += cues.length;
    if (cues.length) this.onCues();
    this.sendCues(cues, ranOut);
    this.toMain({ type: 'status', error: null });
    this.watchSpeech(cues, asked);
    this.updateNotice();
  }

  sendCues(cues, ranOut = false) {
    this.toMain({ type: 'cues', videoId: this.videoId, cues, coverage: this.coverage.ranges, holdMs: this.resumeHoldSec(ranOut) * 1000 });
  }

  pausedShort() {
    const { main, config } = this;
    if (!main || !main.paused) return false;
    const { lead } = this.progress();
    return lead > 0 && lead < config.minLeadSec;
  }

  resumeHoldSec(ranOut) {
    if (!this.main || !this.main.paused) return 0;
    const { lead, done } = this.progress();
    if (done) return 0;
    const hold = this.transcriber.shortageSec(lead, Math.max(1, this.playbackRate())) + NEXT_CUES_MARGIN_SEC;
    return Math.max(hold <= MAX_RESUME_HOLD_SEC ? hold : 0, ranOut ? RUN_OUT_HOLD_SEC : 0);
  }

  nothingMoreUntil(target) {
    const { main, scout, transcriber } = this;
    if (this.endedAt !== null && Date.now() - this.endedAt >= END_SETTLE_MS && transcriber.drained()) return main.duration;
    const skipped = this.soughtTo === target && transcriber.startsAfter(target) && scout.time >= transcriber.commitT;
    return skipped ? transcriber.commitT : null;
  }

  skipMissing(target) {
    const to = this.nothingMoreUntil(target);
    if (to === null) return false;
    const next = this.coverage.ranges.find(([start]) => start > target)?.[0] ?? to;
    this.coverage.add(target, Math.min(next, to));
    this.sendCues([]);
    return true;
  }

  steer() {
    const { main, scout } = this;
    if (!main || (!scout && this.scoutTabId === null) || this.stopped) return;
    if (main.ad) {
      this.steerDuringMainAd();
      return;
    }

    if (main.videoId && main.videoId !== this.videoId) {
      this.videoId = main.videoId;
      this.coverage = new Coverage();
      this.transcriber.reset();
      this.transcriber.lock.reset();
      this.pausedAt = null;
      this.soughtTo = null;
      this.rejoinedAt = null;
      this.restartAudioWait();
      this.resetSpeech();
      chrome.tabs.update(this.scoutTabId, { url: watchUrl(main.videoId, main.time) }).catch(() => {});
      this.hold(5000);
      return;
    }
    if (!scout || Date.now() < this.holdUntil) return;

    const { target, lead, done } = this.progress();

    if (scout.videoId !== this.videoId) {
      if (!done) {
        chrome.tabs.update(this.scoutTabId, { url: watchUrl(this.videoId, target) }).catch(() => {});
        this.hold(5000);
      }
      return;
    }
    if (scout.ad) {
      if (scout.paused && this.pausedAt !== null) this.playScout();
      return;
    }

    if (!done && this.audioMissing(target)) {
      this.recapture(target);
      return;
    }
    if (!done && this.skipMissing(target)) return;

    this.pauseOrPlay({ target, lead, done });

    const rate = Math.max(1, main.rate);
    if (scout.rate !== rate) this.command({ rate });
  }
}
