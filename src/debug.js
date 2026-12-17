import { JOIN_TOLERANCE_SEC } from './coverage.js';
import { CROATIAN, MODE, SERBIAN } from './settings.js';

const HAVE_FUTURE_DATA = 3;
const MS_PER_SEC = 1000;

export function formatDebugInfo(sections) {
  return sections
    .map(([title, rows]) => {
      const lines = rows.filter(([, value]) => value != null && value !== '').map(([key, value]) => `${key}: ${value}`);
      return [`[${title}]`, ...(lines.length ? lines : ['-'])].join('\n');
    })
    .join('\n\n');
}

export function describeTiming(timing) {
  if (!timing) return null;
  const ratio = timing.requestMs / 1000 / timing.audioSec;
  return `${(timing.requestMs / 1000).toFixed(1)} s for ${timing.audioSec.toFixed(1)} s of audio (${ratio.toFixed(2)}× real time)`;
}

export const GPU_MAX_RATIO = 0.2;
export const CPU_MIN_RATIO = 0.5;

export function estimateBackend(timing) {
  if (!timing) return 'unknown: start subtitles once, or update the helper for the exact answer';
  const ratio = timing.requestMs / 1000 / timing.audioSec;
  let guess = 'unclear';
  if (ratio <= GPU_MAX_RATIO) guess = 'probably GPU';
  else if (ratio >= CPU_MIN_RATIO) guess = 'probably CPU';
  return `${guess} (estimated from speed, ${ratio.toFixed(2)}× real time; update the helper for the exact answer)`;
}

export function browserFromBrands(brands) {
  const names = ['Microsoft Edge', 'Opera', 'Brave', 'Google Chrome', 'Chromium'];
  for (const name of names) {
    const brand = brands?.find((b) => b.brand === name);
    if (brand) return `${name.replace('Google ', '').replace('Microsoft ', '')} ${brand.version}`;
  }
  return null;
}

export function browserName(userAgent) {
  const match =
    userAgent.match(/(Edg|OPR|Brave)\/([\d.]+)/) ?? userAgent.match(/(Chrome)\/([\d.]+)/) ?? userAgent.match(/(\w+)\/([\d.]+)$/);
  if (!match) return userAgent;
  const names = { Edg: 'Edge', OPR: 'Opera' };
  return `${names[match[1]] ?? match[1]} ${match[2]}`;
}

function ago(at, now) {
  return at ? `${((now - at) / 1000).toFixed(1)} s ago` : 'never';
}

function clock(t) {
  return Number.isFinite(t) ? `${t.toFixed(1)} s` : '?';
}

function playback({ time, paused, ad }) {
  return [clock(time), paused ? 'paused' : 'playing', ad ? 'ad' : null].filter(Boolean).join(', ');
}

function scoutAdNow(info, now) {
  if (!info.ad) return null;
  if (!info.ad.playing) return info.ad.shown ? 'none, Titl tab still open' : 'none';
  let text = 'playing';
  if (info.adAt) text += `, for ${((now - info.adAt) / 1000).toFixed(1)} s`;
  if (info.ad.skippable) text += ', skippable';
  if (info.ad.shown) text += ', Titl tab open';
  return text;
}

function scoutAdsSeen(info) {
  if (info.ads == null) return null;
  return `${info.ads}, ${((info.adMs ?? 0) / 1000).toFixed(1)} s in all, Titl tab opened ${info.scoutOpens ?? 0} times`;
}

function seconds(ms) {
  return `${(ms / MS_PER_SEC).toFixed(1)} s`;
}

function pageAgo(page, agoMs, now) {
  return agoMs == null ? null : `${seconds(agoMs + now - page.at)} ago`;
}

function readyText(page) {
  if (page.ready) {
    const reasons = {
      end: 'at the end of the video',
      lastPart: 'covered to the last part',
      lead: `covered at least ${page.minLeadSec} s ahead`,
    };
    return `ready: ${reasons[page.readyBy] ?? page.readyBy}`;
  }
  return `ready: no, needs ${page.minLeadSec} s ahead or cover to the last part`;
}

function pageWait(page, now) {
  if (!page) return 'not reported (old page script?)';
  let state = 'not waiting';
  if (page.waiting) state = page.ranOut ? 'waiting, ran out' : 'waiting for subtitles';
  return `${state}, ${readyText(page)} (reported ${seconds(now - page.at)} ago)`;
}

function pageCoveredTo(page, info) {
  if (!page) return null;
  const parts = [page.coveredTo == null ? 'none' : `${clock(page.coveredTo)} (${(page.coveredTo - page.time).toFixed(1)} s ahead)`];
  if (page.translationPending && page.transcribedAhead >= 0) parts.push(`transcribed ${page.transcribedAhead.toFixed(1)} s ahead`);
  parts.push(page.range ? `range ${clock(page.range[0])} to ${clock(page.range[1])}` : 'no range at this time');
  parts.push(`${page.ranges} ranges`);
  parts.push(`video ends at ${clock(page.duration)}`);
  const session = info.coveredTo ?? null;
  const mine = page.coveredTo ?? null;
  const differs = (session === null) !== (mine === null) || (session !== null && Math.abs(session - mine) > JOIN_TOLERANCE_SEC);
  if (differs) parts.push(`differs from the session (${session === null ? 'none' : clock(session)})`);
  return parts.join(', ');
}

function pageHold(page) {
  if (!page || (page.holdLeftMs === 0 && !(page.holdMs > 0))) return null;
  const last = page.holdMs == null ? 'none' : seconds(page.holdMs);
  return `${seconds(page.holdLeftMs)} left when reported, last asked ${last}`;
}

function pageCues(page, now) {
  if (!page) return null;
  return `${page.cuesMessages} messages, last ${pageAgo(page, page.lastCuesAgoMs, now) ?? 'never'}`;
}

function pageNotes(page, now) {
  if (!page) return null;
  const notes = [
    page.skipTranslationWait ? 'translation wait skipped' : null,
    page.translationPending ? 'translation pending' : null,
    page.playOnFrom != null ? `playing on from ${clock(page.playOnFrom)}` : null,
    page.errorShown ? 'error shown' : null,
    page.stallShown ? 'stall notice shown' : null,
    page.failedAgoMs != null ? `failure ${pageAgo(page, page.failedAgoMs, now)}` : null,
    page.pressedAgoMs != null ? `last press ${pageAgo(page, page.pressedAgoMs, now)}` : null,
    page.resumingByUs ? 'resuming' : null,
    page.checkOnPlay ? 'checks on play' : null,
    page.seeking ? 'seeking' : null,
    page.readyState < HAVE_FUTURE_DATA ? `video not loaded (readyState ${page.readyState})` : null,
    page.hidden ? 'tab hidden' : null,
  ];
  return notes.filter((note) => note !== null).join(', ');
}

function sentToPage(sent, now) {
  if (!sent) return null;
  const covered = sent.coveredTo == null ? 'none' : clock(sent.coveredTo);
  return `covered to ${covered} at ${clock(sent.mainTime)}, hold ${seconds(sent.holdMs)}, ${ago(sent.at, now)}`;
}

export function describeLookahead(state, info, now = Date.now()) {
  if (state?.mode !== MODE.LOOKAHEAD || state.status !== 'running') return [];
  if (!info) return [['problem', 'the background worker has no lookahead session; stop and start subtitles again']];
  const capture = info.scout?.capture;
  const t = info.transcriber ?? {};
  const lead = info.main && info.coveredTo != null ? info.coveredTo - info.main.time : null;
  return [
    ['running for', ago(info.startedAt, now).replace(' ago', '')],
    ['main tab', info.main ? playback(info.main) : 'no report yet'],
    ['scout tab', info.scout ? `${playback(info.scout)}${info.scout.videoId !== info.videoId ? ', other video' : ''}` : 'no report yet'],
    ['scout ad now', scoutAdNow(info, now)],
    ['scout ads seen', scoutAdsSeen(info)],
    ['scout reports', `${info.scoutStates}, last ${ago(info.scoutAt, now)}`],
    ['scout capture', capture ? `track ${capture.track ?? 'none'}, ${capture.reads} frames read, ${capture.blocks} blocks, ${capture.sent} sent, ${capture.recaptures ?? 0} re-captures` : 'not reported (old scout script?)'],
    ['scout capture error', capture?.error],
    ['audio received', `${info.audioBlocks} blocks, ${info.audioSec.toFixed(1)} s, last ${ago(info.audioAt, now)}`],
    ['audio for another video', info.otherVideoAudio || null],
    ['audio waiting for a window', `${(t.buffered ?? 0).toFixed(1)} s`],
    ['whisper requests', `${t.requests ?? 0} sent, ${t.failures ?? 0} failed, ${t.silent ?? 0} silent windows skipped`],
    ['last request error', t.lastError ? `${t.lastError} (${ago(t.lastErrorAt, now)})` : null],
    ['subtitles ready ahead', lead != null ? `${lead.toFixed(1)} s` : 'none'],
    ['subtitles last sent to page', sentToPage(info.sentToPage, now)],
    ['page wait', pageWait(info.page, now)],
    ['page covered to', pageCoveredTo(info.page, info)],
    ['page hold', pageHold(info.page)],
    ['page cues', pageCues(info.page, now)],
    ['page notes', pageNotes(info.page, now)],
    ['subtitle lines', info.cues],
    ['scout seeks', info.seeks],
  ];
}

export const SERBIAN_MODEL_LANGUAGES = [SERBIAN, CROATIAN];

export function shortArgs(args) {
  return args?.map((arg) => (arg.includes('/') || arg.includes('\\') ? fileName(arg) : arg)).join(' ');
}

export function fileName(path) {
  return path?.split(/[\\/]/).at(-1);
}

export function modelName(path) {
  return fileName(path)?.replace(/^ggml-/, '').replace(/\.bin$/, '') ?? null;
}

export function modelFor(helper, language) {
  if (!helper?.model) return null;
  if (!SERBIAN_MODEL_LANGUAGES.includes(language)) return modelName(helper.model);
  return modelName(helper.serbian_language_model ?? (helper.serbian_model || helper.model));
}

export function modelInUse(helper, state, language) {
  if (state?.status === 'running' && state.serverModel && state.serverLanguage === language) return modelName(state.serverModel);
  return modelFor(helper, language);
}

export function serbianOffer(helper, language) {
  if (!helper || helper.problem) return { show: false, model: null, reason: `hidden: helper ${helper?.problem ?? 'did not answer'}` };
  if (helper.gpu) return { show: false, model: `not used: whisper-server runs on a GPU, Serbian uses ${modelName(helper.serbian_language_model) ?? 'the configured model'}`, reason: 'hidden: this machine has a GPU' };
  if (!('serbian_model' in helper)) {
    const model = helper.version ? `not used with ${fileName(helper.model) ?? 'this model'} (only with small)` : null;
    return { show: false, model, reason: helper.version ? 'hidden: the helper does not run small' : 'hidden: helper is older than this feature' };
  }
  if (helper.serbian_model) return { show: false, model: helper.serbian_model, reason: 'hidden: already downloaded' };
  if (!SERBIAN_MODEL_LANGUAGES.includes(language)) return { show: false, model: 'not downloaded', reason: `hidden: spoken language is ${language}, not sr or hr` };
  return { show: true, model: 'not downloaded', reason: 'shown' };
}
