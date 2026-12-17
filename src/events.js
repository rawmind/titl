export const EVENT_LOG_SIZE = 300;
export const EVENTS_SHOWN = 100;
export const WATCH_REARM_MS = 10000;

export const EVENT_SRC = Object.freeze({ PAGE: 'page', SESSION: 'session', SCOUT: 'scout' });

export const EVENT = Object.freeze({
  SEEKING: 'seeking',
  SEEKED: 'seeked',
  PLAY: 'play',
  PAUSE: 'pause',
  PLAYING: 'playing',
  ENDED: 'ended',
  LOADSTART: 'loadstart',
  RATECHANGE: 'ratechange',
  PRESS: 'press',
  WAIT_START: 'wait-start',
  WAIT_END: 'wait-end',
  RESUME: 'resume',
  CUES: 'cues',
  HOLD: 'hold',
  CMD_SEEK: 'cmd-seek',
  CMD_PLAY: 'cmd-play',
  CMD_PAUSE: 'cmd-pause',
  CMD_RATE: 'cmd-rate',
  REQUEST: 'request',
  ANSWER: 'answer',
  FAIL: 'fail',
  COVERAGE: 'coverage',
  SKIP_GAP: 'skip-gap',
  ENDED_SEEN: 'ended-seen',
  STALL: 'stall',
  VIDEO_CHANGE: 'video-change',
  PLAY_ON: 'play-on',
  WATCH: 'watch',
  SCOUT_JUMP: 'scout-jump',
  SCOUT_PAUSED: 'scout-paused',
  SCOUT_PLAYING: 'scout-playing',
  SCOUT_ENDED: 'scout-ended',
  SCOUT_AD: 'scout-ad',
  SCOUT_AD_END: 'scout-ad-end',
  SCOUT_VIDEO: 'scout-video',
});

export const WAIT_END = Object.freeze({ LEAD: 'lead', LAST_PART: 'lastPart', AT_END: 'end', USER: 'user', FAILURE: 'failure', LOAD: 'load' });

export const PAGE_EVENTS = new Set([
  EVENT.SEEKING,
  EVENT.SEEKED,
  EVENT.PLAY,
  EVENT.PAUSE,
  EVENT.PLAYING,
  EVENT.ENDED,
  EVENT.LOADSTART,
  EVENT.RATECHANGE,
  EVENT.PRESS,
  EVENT.WAIT_START,
  EVENT.WAIT_END,
  EVENT.RESUME,
  EVENT.CUES,
  EVENT.HOLD,
]);

const PAGE_VALUES = new Set(Object.values(WAIT_END));
const RESERVED = new Set(['at', 'src', 'type']);

function pageFields(event) {
  const kept = Object.entries(event).filter(([key, value]) => !RESERVED.has(key) && (Number.isFinite(value) || typeof value === 'boolean' || PAGE_VALUES.has(value)));
  return Object.fromEntries(kept);
}

export class EventLog {
  constructor(startedAt = Date.now(), size = EVENT_LOG_SIZE) {
    this.startedAt = startedAt;
    this.size = size;
    this.items = [];
  }

  add(src, type, fields = {}, at = Date.now()) {
    this.items.push({ at: Math.round(at - this.startedAt), src, type, ...fields });
    if (this.items.length >= this.size * 2) this.items = this.list();
  }

  addPage(events, sentAt, arrivedAt = Date.now()) {
    if (!Array.isArray(events) || !Number.isFinite(sentAt)) return;
    for (const event of events.slice(-this.size)) {
      if (!PAGE_EVENTS.has(event?.type) || !Number.isFinite(event.at)) continue;
      this.add(EVENT_SRC.PAGE, event.type, pageFields(event), arrivedAt - (sentAt - event.at));
    }
  }

  list() {
    return this.items.toSorted((a, b) => a.at - b.at).slice(-this.size);
  }

  clear(startedAt = Date.now()) {
    this.startedAt = startedAt;
    this.items = [];
  }
}

export class Episode {
  constructor(rearmMs = WATCH_REARM_MS) {
    this.rearmMs = rearmMs;
    this.armed = true;
    this.clearSince = null;
  }

  update(on, now) {
    if (on) {
      this.clearSince = null;
      if (!this.armed) return false;
      this.armed = false;
      return true;
    }
    this.clearSince ??= now;
    if (now - this.clearSince >= this.rearmMs) this.armed = true;
    return false;
  }
}
