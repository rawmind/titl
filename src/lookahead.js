import { rms } from './audio.js';
import { Coverage, JOIN_TOLERANCE_SEC } from './coverage.js';
import { Pace, SAMPLE_RATE, transcribe } from './whisper.js';
import { Transcript, applyScript, cleanText, splitCue, translationSource } from './text.js';
import { LanguageLock } from './detect.js';
import { SERBIAN, scriptFor } from './settings.js';
import { ERROR_CODE, SOURCE, WATCH_CODES } from './diagnostics.js';
import { EVENT, EVENT_SRC, Episode, EventLog } from './events.js';
import { QualityCounter } from './quality.js';

const TAIL_SEC = 1;
const RESUME_LEAD_MARGIN_SEC = 10;
const SEEK_TOLERANCE_SEC = 2;
const MIN_WINDOW_SEC = 0.3;
const SCOUT_BEHIND_SEC = 1;
const SCOUT_AHEAD_MARGIN_SEC = 10;
const SEEK_HOLD_MS = 1500;
const STALE_AUDIO_SLACK_SEC = 0.25;
const ASSUMED_REQUEST_SEC = 5;
const PLAY_ON_SETTLE_MS = 1000;
const PLAY_ON_MARGIN_SEC = 5;
export const END_MARGIN_SEC = 1;
export const STUCK_WAIT_MS = 30000;
export const STALLED_END_MS = 3000;
export const SEEK_CHECK_MS = 5000;
export const SEEK_SETTLE_MS = 1000;
export const SEEK_REACHED_SEC = 2;
export const SEEK_STORM_LIMIT = 5;
export const SEEK_STORM_MS = 60000;
export const MISMATCH_REPORTS = 2;
export { WATCH_CODES };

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
  SCOUT_AUTOPLAY_BLOCKED: 'scoutAutoplayBlocked',
});

export const PLAY_REFUSED = Object.freeze({
  NOT_ALLOWED: 'NotAllowedError',
  NOT_SUPPORTED: 'NotSupportedError',
  ABORT: 'AbortError',
  OTHER: 'other',
});

const PLAY_REFUSED_CODES = new Set(Object.values(PLAY_REFUSED));

export function playRefusedCode(code) {
  if (code == null) return null;
  return PLAY_REFUSED_CODES.has(code) ? code : PLAY_REFUSED.OTHER;
}

const WATCH_LOG_ONLY = new Set([ERROR_CODE.WATCH_SCOUT_STALLED_END]);
const WHISPER_ACTIVITY = new Set([EVENT.REQUEST, EVENT.ANSWER, EVENT.FAIL]);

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
  constructor(config, { transcribe: request, onCues, onError, onLanguage = () => {}, onRequest = () => {}, onEvent = () => {}, neededFrom = () => null }) {
    this.config = config;
    this.transcribe = request;
    this.onCues = onCues;
    this.onError = onError;
    this.onLanguage = onLanguage;
    this.onRequest = onRequest;
    this.onEvent = onEvent;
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

  addAudio({ t0, rate, samples }, acceptGap = false) {
    const t1 = t0 + (samples.length / SAMPLE_RATE) * rate;
    if (this.commitT === null || (this.leavesGap(t0) && !acceptGap) || t0 < this.commitT - JOIN_TOLERANCE_SEC) {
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
        while (this.skipGap() || (await this.step()));
      }
    } finally {
      this.busy = false;
    }
  }

  retry() {
    if (this.retryAt !== null) this.pump();
  }

  firstBreak() {
    return this.blocks.findIndex((b, i) => i > 0 && (b.rate !== this.blocks[0].rate || b.t0 > this.blocks[i - 1].t1 + JOIN_TOLERANCE_SEC));
  }

  skipGap() {
    const from = this.commitT;
    const t0 = this.blocks[0]?.t0 ?? from;
    if (t0 <= from + JOIN_TOLERANCE_SEC) return false;
    this.commitT = t0;
    this.onCues([], from, t0, false);
    return true;
  }

  async step() {
    if (!this.blocks.length) return false;
    const { rate } = this.blocks[0];
    const firstBreak = this.firstBreak();
    const last = this.blocks.at(firstBreak < 0 ? -1 : firstBreak - 1);
    const closed = this.final || firstBreak > 0;
    const ws = this.commitT;
    const available = last.t1 - ws;
    const gen = this.gen;
    const needed = this.config.lookaheadWindowSec * rate;
    if (firstBreak > 0 && available < MIN_WINDOW_SEC) {
      this.commit(gen, ws, last.t1, [], false);
      return true;
    }
    if (available < (closed ? MIN_WINDOW_SEC : needed)) return false;

    const we = ws + Math.min(available, this.config.maxWindowSec * rate);
    if (this.skipWatched(rate)) return true;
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
    this.onEvent(EVENT.REQUEST, { from: ws, to: we });
    try {
      result = await this.transcribe(samples, this.lock.request);
    } catch (err) {
      this.onEvent(EVENT.FAIL, { from: ws, to: we, took: (Date.now() - startedAt) / 1000 });
      return this.failed(err, gen);
    }
    this.tookSec = (Date.now() - startedAt) / 1000;
    this.onEvent(EVENT.ANSWER, { from: ws, to: we, took: this.tookSec });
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

  failed(err, gen) {
    this.stats.failures++;
    this.stats.lastError = err.message;
    this.stats.lastErrorAt = Date.now();
    if (gen !== this.gen) return true;
    this.retryAt = Date.now() + RETRY_DELAY_MS;
    this.wake = false;
    this.onError(err);
    return false;
  }

  skipWatched(rate) {
    const needed = this.neededFrom();
    if (needed === null) return false;
    const from = Math.min(needed, this.end() - this.config.maxWindowSec * rate);
    if (from <= this.commitT) return false;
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

  requestSec() {
    return this.tookSec || ASSUMED_REQUEST_SEC;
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

  reaches(time) {
    return this.commitT !== null && this.end() >= time - JOIN_TOLERANCE_SEC;
  }

  holds(time) {
    return this.reaches(time) && !this.startsAfter(time);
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
  playRefused = null;

  constructor(mainTabId, config, { onLanguage = () => {}, onTiming = () => {}, onError = () => {}, onCues = () => {}, quality = new QualityCounter() } = {}) {
    this.mainTabId = mainTabId;
    this.quality = quality;
    this.config = config;
    this.scoutTabId = null;
    this.videoId = null;
    this.coverage = new Coverage();
    this.transcribed = new Coverage();
    this.main = null;
    this.contentTime = 0;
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
    this.soughtAgain = null;
    this.rejoinedAt = null;
    this.lastSeek = { to: null, at: null, repeats: 0 };
    this.uncoveredSince = null;
    this.pageWait = null;
    this.sentToPage = null;
    this.uselessJumps = 0;
    this.failureShown = false;
    this.endedAt = null;
    this.speed = new SpeedCheck();
    this.slow = false;
    this.slowReported = false;
    this.restartAudioWait();
    this.resetSpeech();
    this.stats = { startedAt: Date.now(), scoutStates: 0, scoutAt: null, audioBlocks: 0, audioSec: 0, audioAt: null, otherVideoAudio: 0, seeks: 0, cues: 0, ads: 0, adAt: null, adMs: 0, scoutOpens: 0 };
    this.log = new EventLog(this.stats.startedAt);
    this.watches = new Map(WATCH_CODES.map((code) => [code, new Episode()]));
    this.contentDuration = null;
    this.waitingSince = null;
    this.coverageAt = null;
    this.whisperAt = null;
    this.stalledEndSince = null;
    this.seekCheck = null;
    this.seekIgnored = false;
    this.seekTimes = [];
    this.mismatches = 0;
    this.reportsSinceSend = 0;
    this.sentFor = null;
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
      onEvent: (type, fields) => this.onTranscriberEvent(type, fields),
      onError: (err) => {
        this.onError(SOURCE.WHISPER_REQUEST, err);
        this.failureShown = true;
        this.toMain({ type: 'status', error: err.message });
      },
    });
  }

  async start({ videoId, time }) {
    this.videoId = videoId;
    this.contentTime = time;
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
    this.log.clear();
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

  logEvent(type, fields = {}, src = EVENT_SRC.SESSION) {
    if (!this.stopped) this.log.add(src, type, fields);
  }

  onTranscriberEvent(type, fields) {
    if (WHISPER_ACTIVITY.has(type)) this.whisperAt = Date.now();
    this.logEvent(type, fields);
  }

  logCommand({ seek, play, pause, rate }) {
    if (seek != null) this.logEvent(EVENT.CMD_SEEK, { to: seek });
    else if (pause) this.logEvent(EVENT.CMD_PAUSE);
    else if (play) this.logEvent(EVENT.CMD_PLAY);
    if (rate) this.logEvent(EVENT.CMD_RATE, { rate });
  }

  navigateScout(videoId, time) {
    this.seekCheck = null;
    chrome.tabs.update(this.scoutTabId, { url: watchUrl(videoId, time) }).catch(() => {});
  }

  command(cmd) {
    this.logCommand(cmd);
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
    if (this.capturedBeforeSeek(samples.length / SAMPLE_RATE) || this.rejoin(msg.t0)) return;
    const needed = this.neededFrom();
    this.transcriber.addAudio({ t0: msg.t0, rate: msg.rate, samples }, needed === null || this.transcriber.reaches(needed));
  }

  capturedBeforeSeek(lengthSec) {
    const { at } = this.lastSeek;
    return at !== null && (Date.now() - at) / 1000 < lengthSec - STALE_AUDIO_SLACK_SEC;
  }

  neededFrom() {
    const { main } = this;
    if (!main || main.ad || (main.videoId && main.videoId !== this.videoId)) return null;
    return this.progress().target;
  }

  rejoin(t0) {
    const { transcriber } = this;
    const needed = this.neededFrom();
    if (!transcriber.leavesGap(t0) || (needed !== null && !transcriber.reaches(needed)) || this.playsUncovered()) return false;
    const end = transcriber.end();
    if (this.rejoinedAt === end) return false;
    this.rejoinedAt = end;
    this.seekScout(end);
    return true;
  }

  seekScout(time) {
    this.stats.seeks++;
    const { to, repeats } = this.lastSeek;
    const now = Date.now();
    this.lastSeek = { to: time, at: now, repeats: to === time ? repeats + 1 : 0 };
    this.seekCheck = { to: time, firstAt: this.seekCheck?.firstAt ?? now, lastAt: now };
    this.seekTimes.push(now);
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
    this.logScout(this.scout, state, Date.now() - (this.stats.scoutAt ?? Date.now()));
    this.scout = state;
    const captureError = state.capture?.error ?? null;
    if (captureError && captureError !== this.captureError) this.onError(SOURCE.SCOUT_CAPTURE, captureError);
    this.captureError = captureError;
    this.notePlayRefused(playRefusedCode(state.playRefused));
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
    if (this.scoutAtEnd(state)) {
      if (this.endedAt === null) this.logEvent(EVENT.ENDED_SEEN, { time: state.time });
      this.endedAt ??= now;
      this.transcriber.finish();
    } else {
      this.endedAt = null;
    }
    if (!this.stopped) this.transcriber.retry();
    this.steer();
    this.watchAudio();
    this.watchScout(state, now);
  }

  notePlayRefused(code) {
    if (code === this.playRefused) return;
    this.playRefused = code;
    if (code !== null) this.logEvent(EVENT.PLAY_REFUSED, { code }, EVENT_SRC.SCOUT);
  }

  onMainState(state) {
    const now = Date.now();
    if (!this.stopped) this.log.addPage(state.events, state.sentAt, now);
    if (!state.ad && (!state.videoId || state.videoId === this.videoId)) this.contentDuration = state.duration;
    const jumped = this.main !== null && this.jumped(this.main, state, now - this.mainAt);
    if (jumped) this.restartAudioWait();
    if (jumped && !this.main.ad && !state.ad) this.forgetFailure();
    if (!this.stopped) this.countPlay(state, now);
    this.main = state;
    this.mainAt = now;
    if (state.wait) this.pageWait = { ...state.wait, at: now };
    if (!state.ad) this.contentTime = state.time;
    if (jumped) this.uselessJumps = 0;
    if (jumped || !this.playsUncovered()) this.uncoveredSince = null;
    if (this.playsUncovered()) this.uncoveredSince ??= now;
    if (!this.stopped) this.transcriber.retry();
    this.updateSlow();
    this.steer();
    this.watchAudio();
    this.watchPage(state, now);
  }

  countPlay(state, now) {
    const sameVideo = !state.videoId || state.videoId === this.videoId;
    const playing = sameVideo && !state.paused && !state.seeking && !state.ad;
    this.quality.page(state, now, playing, playing && this.coverage.endAt(state.time) !== null);
  }

  logScout(before, after, elapsedMs) {
    if (!before) return;
    const { time } = after;
    if (after.videoId !== before.videoId) {
      this.logEvent(EVENT.SCOUT_VIDEO, { other: after.videoId !== this.videoId, time }, EVENT_SRC.SCOUT);
      return;
    }
    if (after.ad !== before.ad) this.logEvent(after.ad ? EVENT.SCOUT_AD : EVENT.SCOUT_AD_END, { time }, EVENT_SRC.SCOUT);
    if (after.ended && !before.ended) this.logEvent(EVENT.SCOUT_ENDED, { time }, EVENT_SRC.SCOUT);
    else if (after.paused !== before.paused) this.logEvent(after.paused ? EVENT.SCOUT_PAUSED : EVENT.SCOUT_PLAYING, { time }, EVENT_SRC.SCOUT);
    if (!after.ad && !before.ad && this.jumped(before, after, elapsedMs)) this.logEvent(EVENT.SCOUT_JUMP, { from: before.time, to: time }, EVENT_SRC.SCOUT);
  }

  watch(code, on, now) {
    if (!this.watches.get(code).update(on, now) || this.stopped) return;
    this.quality.watch(code);
    this.logEvent(EVENT.WATCH, { code });
    if (!WATCH_LOG_ONLY.has(code)) this.onError(SOURCE.LOOKAHEAD, code);
  }

  watchSeekStorm(now) {
    this.seekTimes = this.seekTimes.filter((at) => now - at < SEEK_STORM_MS);
    this.watch(ERROR_CODE.WATCH_SEEK_STORM, this.seekTimes.length > SEEK_STORM_LIMIT, now);
  }

  watchPage(state, now) {
    const wait = state.wait ?? null;
    this.waitingSince = wait?.waiting ? (this.waitingSince ?? now) : null;
    const quietSince = Math.max(this.waitingSince ?? now, this.coverageAt ?? -Infinity, this.whisperAt ?? -Infinity);
    this.watch(ERROR_CODE.WATCH_STUCK_WAIT, this.waitingSince !== null && now - quietSince > STUCK_WAIT_MS, now);
    this.reportsSinceSend++;
    this.mismatches = this.pageMisses(state, wait) ? this.mismatches + 1 : 0;
    this.watch(ERROR_CODE.WATCH_COVERAGE_MISMATCH, this.mismatches >= MISMATCH_REPORTS, now);
    this.watchSeekStorm(now);
  }

  pageMisses(state, wait) {
    const sent = this.sentToPage;
    if (!wait || !sent || sent.mainTime === null || this.reportsSinceSend < 1) return false;
    if (state.ad || wait.translationPending || this.sentFor !== this.videoId || (state.videoId && state.videoId !== this.videoId)) return false;
    if (!Number.isFinite(wait.time) || Math.abs(wait.time - sent.mainTime) > JOIN_TOLERANCE_SEC) return false;
    const page = wait.coveredTo ?? null;
    const session = this.coverage.endAt(wait.time);
    if (page === null || session === null) return page !== session;
    return Math.abs(page - session) > JOIN_TOLERANCE_SEC;
  }

  watchScout(state, now) {
    const duration = this.contentDuration;
    const sameVideo = state.videoId === this.videoId;
    const atEnd = sameVideo && Number.isFinite(duration) && !state.paused && !state.ended && !state.ad && Math.abs(duration - state.time) <= END_MARGIN_SEC;
    this.stalledEndSince = atEnd ? (this.stalledEndSince ?? now) : null;
    this.watch(ERROR_CODE.WATCH_SCOUT_STALLED_END, atEnd && now - this.stalledEndSince > STALLED_END_MS, now);
    this.checkSeek(state, now, sameVideo, duration);
    this.watch(ERROR_CODE.WATCH_SEEK_IGNORED, this.seekIgnored, now);
    this.watchSeekStorm(now);
  }

  checkSeek(state, now, sameVideo, duration) {
    const check = this.seekCheck;
    if (check === null) return;
    if (!sameVideo) {
      this.seekCheck = null;
      return;
    }
    if (state.ad) {
      check.firstAt = now;
      check.lastAt = now;
      return;
    }
    if (now - check.firstAt < SEEK_CHECK_MS || now - check.lastAt < SEEK_SETTLE_MS) return;
    const to = Number.isFinite(duration) ? Math.min(check.to, duration) : check.to;
    const played = ((now - check.lastAt) / 1000) * Math.max(1, state.rate);
    this.seekIgnored = state.time < to - SEEK_REACHED_SEC || state.time > to + played + SEEK_REACHED_SEC;
    this.seekCheck = null;
  }

  jumped(before, after, elapsedMs) {
    const furthest = before.time + (elapsedMs / 1000) * Math.max(before.rate, after.rate);
    return after.time < before.time - SEEK_TOLERANCE_SEC || after.time > furthest + SEEK_TOLERANCE_SEC;
  }

  forgetFailure() {
    if (!this.failureShown || this.stopped) return;
    this.failureShown = false;
    this.toMain({ type: 'status', error: null });
  }

  playsUncovered() {
    const { main } = this;
    return main !== null && !main.paused && !main.seeking && !main.ad && this.coverage.endAt(main.time) === null;
  }

  playsBecauseOfFailure() {
    return this.failureShown || (this.notice !== null && this.notice !== NOTICE.NO_SPEECH);
  }

  playsOn() {
    const { main, config } = this;
    if (config.minLeadSec === 0) return !main.paused && !main.ad;
    if (!this.playsUncovered() || this.playsBecauseOfFailure()) return false;
    return this.uncoveredSince !== null && Date.now() - this.uncoveredSince >= PLAY_ON_SETTLE_MS;
  }

  reachedByNextAnswer() {
    const { main, config, coverage } = this;
    const time = main.time + this.transcriber.requestSec() * this.playbackRate();
    if (config.minLeadSec === 0) return time;
    const nextCovered = coverage.ranges.find(([start]) => start > main.time)?.[0] ?? time;
    return Math.min(time, nextCovered);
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
    const { main, coverage } = this;
    const from = this.playsOn() ? this.reachedByNextAnswer() : main.time;
    const target = coverage.endAt(from) ?? from;
    return { target, lead: this.leadAt(main.time), done: this.nearEnd(target) };
  }

  leadAt(time) {
    return Math.max(0, (this.coverage.endAt(time) ?? time) - time);
  }

  nearEnd(time) {
    const { duration } = this.main;
    return Number.isFinite(duration) && time >= duration - END_MARGIN_SEC;
  }

  scoutAtEnd(state) {
    const { main } = this;
    if (state.videoId !== this.videoId) return false;
    if (state.ended) return true;
    if (!main || main.ad || state.ad || (main.videoId && main.videoId !== this.videoId)) return false;
    return main.duration > END_MARGIN_SEC && this.nearEnd(state.time);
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
    return !this.scoutAtEnd(scout) && !(scout.paused && (lead >= config.maxLeadSec - RESUME_LEAD_MARGIN_SEC || this.bufferFull(target)));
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
    this.logEvent(EVENT.STALL, { code: cause });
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
    if (this.stall === ERROR_CODE.SCOUT_PAUSED && this.playRefused === PLAY_REFUSED.NOT_ALLOWED) return NOTICE.SCOUT_AUTOPLAY_BLOCKED;
    return STALL_NOTICES[this.stall] ?? (this.noSpeech ? NOTICE.NO_SPEECH : null);
  }

  updateNotice() {
    const notice = this.currentNotice();
    if (notice === this.notice || this.stopped) return;
    if (notice === null) this.uncoveredSince = null;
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

  aheadLimitSec() {
    return this.config.maxWindowSec * this.scout.rate + SCOUT_AHEAD_MARGIN_SEC;
  }

  audioMissing(target) {
    const { scout, transcriber } = this;
    if (scout.time < target - SCOUT_BEHIND_SEC) return true;
    if (this.endedAt !== null && transcriber.commitT === null) return this.soughtTo !== target;
    if (transcriber.startsAfter(target)) {
      const largeGap = transcriber.commitT - target > this.aheadLimitSec();
      return this.soughtTo !== target || (largeGap && this.soughtAgain !== target);
    }
    const capturedTo = Math.max(target, transcriber.end() ?? target);
    const tries = this.lastSeek.to === this.recaptureFrom(target) ? this.lastSeek.repeats : 0;
    return scout.time > capturedTo + this.aheadLimitSec() * 2 ** tries;
  }

  recaptureFrom(target) {
    return this.transcriber.holds(target) ? this.transcriber.end() : target;
  }

  playOnLeadSec() {
    const margin = PLAY_ON_MARGIN_SEC * 2 ** this.uselessJumps;
    return (this.config.lookaheadWindowSec + this.transcriber.requestSec() + margin) * Math.max(1, this.playbackRate());
  }

  playOnTarget() {
    const ahead = this.main.time + this.playOnLeadSec();
    const coveredTo = this.coverage.endAt(ahead);
    return { to: coveredTo ?? ahead, covered: coveredTo !== null };
  }

  cannotCatchUp() {
    const { main, scout, transcriber, config } = this;
    const { to } = this.playOnTarget();
    if (this.nearEnd(to)) return false;
    const enough = (config.lookaheadWindowSec + transcriber.requestSec()) * Math.max(1, this.playbackRate());
    if (scout.time < main.time + enough) return true;
    return (transcriber.commitT ?? scout.time) > to + SCOUT_AHEAD_MARGIN_SEC;
  }

  moveAhead() {
    const { to: time, covered } = this.playOnTarget();
    this.logEvent(EVENT.PLAY_ON, { from: this.main.time, to: time });
    if (!covered) this.uselessJumps++;
    this.transcriber.reset();
    this.soughtTo = covered ? time : null;
    this.seekScout(time);
  }

  recapture(target) {
    const from = this.recaptureFrom(target);
    if (!this.transcriber.holds(target)) {
      if (this.soughtTo === target && this.transcriber.startsAfter(target)) this.soughtAgain = target;
      this.transcriber.reset();
      this.soughtTo = target;
    }
    this.seekScout(from);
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
    else if (scout.paused && !this.scoutAtEnd(scout) && !done && !full && lead < config.maxLeadSec - RESUME_LEAD_MARGIN_SEC) this.playScout();
  }

  steerDuringMainAd() {
    const { main, scout, transcriber, contentTime } = this;
    if (!scout || scout.ad || scout.videoId !== this.videoId) return;
    const otherVideo = main.videoId && main.videoId !== this.videoId;
    if (scout.paused && (this.pausedAt === null || otherVideo)) return;
    const lead = Math.max(this.leadAt(contentTime), (transcriber.commitT ?? contentTime) - contentTime);
    this.pauseOrPlay({ target: transcriber.commitT, lead, done: false });
  }

  debugInfo() {
    const { main, scout, coverage, transcriber } = this;
    return {
      ...this.stats,
      videoId: this.videoId,
      scoutTabId: this.scoutTabId,
      main: main && { time: main.time, paused: main.paused, ad: main.ad },
      scout: scout && { videoId: scout.videoId, time: scout.time, paused: scout.paused, ad: scout.ad, capture: scout.capture },
      playRefused: this.playRefused,
      ad: { playing: this.scoutAd, skippable: this.scoutSkippable, shown: this.scoutShown, noAdStates: this.noAdStates },
      coveredTo: main ? (coverage.endAt(main.time) ?? null) : null,
      transcriber: { ...transcriber.stats, buffered: transcriber.buffered() },
      page: this.pageWait,
      sentToPage: this.sentToPage,
      events: this.log.list(),
    };
  }

  newLines(cues) {
    return cues.flatMap((cue) => {
      const [start, end] = this.transcribed.outside(cue.start, cue.end);
      const left = end - start;
      const covered = cue.end - cue.start - left;
      return covered > 0 && left <= Math.min(covered, JOIN_TOLERANCE_SEC) ? [] : [{ ...cue, start, end }];
    });
  }

  emit(answered, from, to, asked) {
    const ranOut = this.pausedShort();
    const cues = this.newLines(answered);
    this.coverage.add(from, to);
    this.logEvent(EVENT.COVERAGE, { from, to });
    this.coverageAt = Date.now();
    if (asked) this.transcribed.add(from, to);
    this.soughtTo = null;
    this.soughtAgain = null;
    this.uselessJumps = 0;
    if (this.failureShown) this.uncoveredSince = null;
    this.failureShown = false;
    this.stats.cues += cues.length;
    if (cues.length) this.onCues();
    this.sendCues(cues, ranOut);
    this.toMain({ type: 'status', error: null });
    this.watchSpeech(cues, asked);
    this.updateNotice();
  }

  sendCues(cues, ranOut = false) {
    const holdMs = this.resumeHoldSec(ranOut) * 1000;
    const mainTime = this.main?.time ?? null;
    this.sentToPage = { mainTime, coveredTo: mainTime === null ? null : this.coverage.endAt(mainTime), holdMs, at: Date.now() };
    this.sentFor = this.videoId;
    this.reportsSinceSend = 0;
    this.toMain({ type: 'cues', videoId: this.videoId, cues, coverage: this.coverage.ranges, holdMs });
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
    if (this.endedAt !== null && Date.now() - this.endedAt >= END_SETTLE_MS && transcriber.drained()) return Number.isFinite(main.duration) ? main.duration : null;
    const skipped = this.soughtTo === target && transcriber.startsAfter(target) && scout.time >= transcriber.commitT;
    return skipped ? transcriber.commitT : null;
  }

  skipMissing(target) {
    const to = this.nothingMoreUntil(target);
    if (to === null) return false;
    const next = this.coverage.ranges.find(([start]) => start > target)?.[0] ?? to;
    this.coverage.add(target, Math.min(next, to));
    this.logEvent(EVENT.SKIP_GAP, { from: target, to: Math.min(next, to) });
    this.coverageAt = Date.now();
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
      this.logEvent(EVENT.VIDEO_CHANGE, { time: main.time });
      this.videoId = main.videoId;
      this.coverage = new Coverage();
      this.transcribed = new Coverage();
      this.transcriber.reset();
      this.transcriber.lock.reset();
      this.pausedAt = null;
      this.soughtTo = null;
      this.soughtAgain = null;
      this.rejoinedAt = null;
      this.uncoveredSince = null;
      this.uselessJumps = 0;
      this.forgetFailure();
      this.restartAudioWait();
      this.resetSpeech();
      this.navigateScout(main.videoId, main.time);
      this.hold(5000);
      return;
    }
    if (!scout || Date.now() < this.holdUntil) return;

    const { target, lead, done } = this.progress();

    if (scout.videoId !== this.videoId) {
      if (!done) {
        this.navigateScout(this.videoId, target);
        this.hold(5000);
      }
      return;
    }
    if (scout.ad) {
      if (scout.paused && this.pausedAt !== null) this.playScout();
      return;
    }

    const rate = Math.max(1, this.playbackRate());
    if (scout.rate !== rate) this.command({ rate });

    if (!done && this.captureNeeded(target)) return;
    this.pauseOrPlay({ target, lead, done });
  }

  captureNeeded(target) {
    const playsOn = this.playsOn();
    if (this.playsUncovered() || (playsOn && this.coverage.endAt(target) === null)) {
      if (!playsOn || !this.cannotCatchUp()) return false;
      this.moveAhead();
      return true;
    }
    if (this.audioMissing(target)) {
      this.recapture(target);
      return true;
    }
    return this.skipMissing(target);
  }
}
