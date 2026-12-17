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
  PLAY_REFUSED: 'play-refused',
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

export const SEC_DECIMALS = 2;
export const TOOK_DECIMALS = 3;
export const MS_DECIMALS = 0;

const DECIMALS = Object.freeze({
  time: SEC_DECIMALS,
  from: SEC_DECIMALS,
  to: SEC_DECIMALS,
  coveredTo: SEC_DECIMALS,
  took: TOOK_DECIMALS,
  holdMs: MS_DECIMALS,
  holdLeftMs: MS_DECIMALS,
});

export const MERGED_EVENTS = new Set([EVENT.CMD_SEEK, EVENT.CMD_PLAY, EVENT.CMD_PAUSE, EVENT.CMD_RATE, EVENT.STALL]);

const PAGE_VALUES = new Set(Object.values(WAIT_END));
const RESERVED = new Set(['at', 'src', 'type', 'count']);

function rounded(fields) {
  const round = ([key, value]) => {
    const decimals = DECIMALS[key];
    if (decimals === undefined || !Number.isFinite(value)) return [key, value];
    const scale = 10 ** decimals;
    return [key, Math.round(value * scale) / scale];
  };
  return Object.fromEntries(Object.entries(fields).map(round));
}

function sameFields(event, fields) {
  const keys = Object.keys(fields);
  const own = Object.keys(event).filter((key) => !RESERVED.has(key));
  return own.length === keys.length && keys.every((key) => event[key] === fields[key]);
}

function pageFields(event) {
  const kept = Object.entries(event).filter(([key, value]) => !RESERVED.has(key) && (Number.isFinite(value) || typeof value === 'boolean' || PAGE_VALUES.has(value)));
  return Object.fromEntries(kept);
}

export class EventLog {
  constructor(startedAt = Date.now(), size = EVENT_LOG_SIZE) {
    this.startedAt = startedAt;
    this.size = size;
    this.items = [];
    this.lastOwn = null;
  }

  add(src, type, fields = {}, at = Date.now()) {
    const values = rounded(fields);
    const last = this.lastOwn;
    if (src === EVENT_SRC.SESSION && MERGED_EVENTS.has(type) && last?.src === src && last.type === type && sameFields(last, values)) {
      last.count = (last.count ?? 1) + 1;
      return;
    }
    const event = { at: Math.round(at - this.startedAt), src, type, ...values };
    this.items.push(event);
    if (src !== EVENT_SRC.PAGE) this.lastOwn = event;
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
    this.lastOwn = null;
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
