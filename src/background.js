import { AUTO, MODE, loadSettings, validateSettings } from './settings.js';
import { LookaheadSession } from './lookahead.js';
import { helperInfo, resolveServer } from './server.js';
import { translateWithLlm } from './llm.js';
import { WELCOME_PAGE, uninstallUrl } from './site.js';
import { pushError } from './errors.js';
import { uiLocale } from './i18n.js';
import { RATING_KEY, countSession, sessionCounts } from './rating.js';
import { HELPER } from './helper.js';
import { ERROR_CODE, SOURCE, backendFrom, browserVersion, changes, diagnosticParams, errorCode, exitCode, helperBackend, helperStatusCode, isStartSource, isTranslationSource, loadDiagnostics, recordDiagnostics, seedDiagnostics } from './diagnostics.js';
import { FlushTimer, QualityCounter } from './quality.js';
import { PLATFORM_HINTS, answeredHardware, browserHardware, helperHardware, modelName } from './hardware.js';

const OFFSCREEN_URL = 'src/offscreen.html';

let lookahead = null;

async function getState() {
  const { state } = await chrome.storage.session.get('state');
  return state ?? { tabId: null, status: 'idle' };
}

async function setState(patch) {
  const state = { ...(await getState()), ...patch };
  await chrome.storage.session.set({ state });
  return state;
}

let errorWrites = Promise.resolve();

async function seedNow() {
  const { version } = chrome.runtime.getManifest();
  const rating = (await chrome.storage.local.get(RATING_KEY))[RATING_KEY];
  return seedDiagnostics(version, rating, await loadSettings());
}

function note(change) {
  return recordDiagnostics(change, { seed: seedNow, onChange: setUninstallPage });
}

const quality = new QualityCounter();
const flusher = new FlushTimer(flushQuality, { delay: () => quality.flushDelay() });

function flushQuality() {
  const delta = quality.take();
  if (quality.running) flusher.poke();
  return delta ? note(changes.quality(delta)) : Promise.resolve();
}

function endQuality() {
  quality.stop();
  return flusher.now();
}

function noteError(source, error, message) {
  const code = errorCode(source, message);
  if (error?.helperReplied) note(changes.helperReplied);
  note(isStartSource(source) ? changes.startFailed(code, exitCode(message)) : changes.sessionError(source, code));
}

function recordError(source, error) {
  const message = error?.message ?? error;
  if (!message) return errorWrites;
  noteError(source, error, message);
  if (isTranslationSource(source)) {
    quality.translationFailed();
    flusher.poke();
  }
  errorWrites = errorWrites
    .then(async () => {
      const { errors } = await chrome.storage.session.get('errors');
      await chrome.storage.session.set({ errors: pushError(errors, { source, message, at: Date.now() }) });
    })
    .catch(() => {});
  return errorWrites;
}

self.addEventListener('error', (e) => recordError('background', e.error ?? e.message));
self.addEventListener('unhandledrejection', (e) => recordError('background', e.reason));

function sendToTab(tabId, msg) {
  if (tabId == null) return Promise.resolve();
  return chrome.tabs.sendMessage(tabId, msg).catch(() => {});
}

async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'ping' });
  } catch {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ['src/content.css'] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ['src/content.js'] });
  }
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Capture tab audio and send it to the local whisper.cpp server',
  });
}

async function announceLanguage(language) {
  const { tabId } = await setState({ language });
  return sendToTab(tabId, { type: 'language', language });
}

async function startLive(tabId, config) {
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'start', streamId, config });
  if (!res?.ok) throw new Error(res?.error ?? 'Failed to start audio capture');
}

let starting = null;

function start(tabId, startedAt) {
  starting ??= startSession(tabId, startedAt).finally(() => {
    starting = null;
  });
  return starting;
}

async function abandonStart(tabId) {
  endQuality();
  await setState({ tabId, scoutTabId: lookahead?.scoutTabId ?? null });
  await stop(false);
}

async function startSession(tabId, startedAt) {
  if ((await getState()).tabId != null) await stop();
  const fresh = startedAt == null;
  if (fresh) {
    await resetSubtitleCount();
    note(changes.sessionStarted);
  }

  const config = await loadSettings();
  const invalid = validateSettings(config);
  if (invalid) throw new Error(invalid);

  await setState({ status: 'starting', language: null, timing: null });
  try {
    await startOn(tabId, config, startedAt, fresh);
  } catch (err) {
    await abandonStart(tabId);
    throw err;
  }
}

const ESTIMATE_AT_SAMPLE = 3;
const SUBTITLES_COUNTED_KEY = 'subtitlesCounted';
let timingSamples = 0;
let subtitlesCounted = false;
let subtitleCount = Promise.resolve();

function noteTiming(timing) {
  quality.timing(timing);
  flusher.poke();
  timingSamples += 1;
  if (timingSamples === ESTIMATE_AT_SAMPLE) note(changes.backend(backendFrom(timing), false));
}

async function resetSubtitleCount() {
  subtitlesCounted = false;
  await chrome.storage.session.set({ [SUBTITLES_COUNTED_KEY]: false });
}

function noteSubtitles() {
  if (subtitlesCounted) return subtitleCount;
  subtitleCount = subtitleCount
    .then(async () => {
      if ((await chrome.storage.session.get(SUBTITLES_COUNTED_KEY))[SUBTITLES_COUNTED_KEY]) return;
      await chrome.storage.session.set({ [SUBTITLES_COUNTED_KEY]: true });
      await note(changes.firstSubtitles);
    })
    .catch(() => {});
  subtitlesCounted = true;
  return subtitleCount;
}

async function noteHelperBackend() {
  const info = await helperInfo();
  const backend = helperBackend(info);
  if (backend) await note(changes.backend(backend, true));
  await noteHelperHardware(info);
}

async function readBrowserHardware() {
  const nav = self.navigator;
  const { arch } = await chrome.runtime.getPlatformInfo();
  const agent = nav?.userAgentData;
  const high = typeof agent?.getHighEntropyValues === 'function' ? await agent.getHighEntropyValues([...PLATFORM_HINTS]).catch(() => null) : null;
  return browserHardware({ arch, threads: nav?.hardwareConcurrency, deviceMemory: nav?.deviceMemory, platformVersion: high?.platformVersion });
}

async function noteBrowserHardware() {
  return note(changes.browserHardware(await readBrowserHardware()));
}

async function noteHelperHardware(info) {
  const fields = helperHardware(info);
  if (!answeredHardware(fields)) return;
  const fallback = await readBrowserHardware().catch(() => ({}));
  await note(changes.helperHardware(fields, fallback));
}

async function startOn(tabId, config, startedAt = Date.now(), fresh = false) {
  timingSamples = 0;
  const { url: serverUrl, model: serverModel, viaHelper } = await resolveServer(config);
  if (viaHelper) {
    note(changes.helperReplied);
    if (fresh) noteHelperBackend().catch(() => {});
  }
  config.serverUrl = serverUrl;

  await ensureContentScript(tabId);
  const info = await chrome.tabs.sendMessage(tabId, { type: 'info' });
  const mode = config.mode === MODE.LOOKAHEAD && info?.videoId && !info.live ? MODE.LOOKAHEAD : MODE.LIVE;

  await sendToTab(tabId, {
    type: 'overlay-start',
    mode,
    options: {
      showEarlySec: config.showEarlySec,
      minLeadSec: config.minLeadSec,
      language: config.language,
      translateTo: config.translateTo,
      translationEngine: config.translationEngine,
      showOriginal: config.showOriginal,
      blurTranslation: config.blurTranslation,
      subtitleSize: config.subtitleSize,
    },
  });
  if (mode === MODE.LOOKAHEAD) {
    lookahead = new LookaheadSession(tabId, config, {
      quality,
      onLanguage: announceLanguage,
      onTiming: (timing) => {
        noteTiming(timing);
        return setState({ timing });
      },
      onCues: noteSubtitles,
      onError: recordError,
    });
    await lookahead.start(info);
  } else {
    await startLive(tabId, config);
  }
  await setState({
    tabId,
    mode,
    scoutTabId: lookahead?.scoutTabId ?? null,
    serverUrl: config.serverUrl,
    serverModel,
    serverLanguage: config.language,
    ...(config.language === AUTO ? {} : { language: config.language }),
    status: 'running',
    startedAt,
    lag: 0,
    delayed: false,
    error: null,
  });
  note(changes.running(mode));
  note(changes.model(viaHelper ? modelName(serverModel) : null));
  noteBrowserHardware().catch(() => {});
  quality.run(startedAt);
  flusher.poke();
}

async function recordSession(durationMs) {
  const stored = (await chrome.storage.local.get(RATING_KEY))[RATING_KEY];
  const next = countSession(stored, durationMs);
  if (next !== stored) await chrome.storage.local.set({ [RATING_KEY]: next });
}

function sessionStats() {
  if (!lookahead) return {};
  const { requests, failures } = lookahead.transcriber.stats;
  return { cues: lookahead.stats.cues, requests, failures };
}

let stopping = null;

function stop(record = true) {
  stopping ??= stopSession(record).finally(() => {
    stopping = null;
  });
  return stopping;
}

async function stopSession(record) {
  const { tabId, scoutTabId, status, startedAt, error } = await getState();
  const durationMs = startedAt ? Date.now() - startedAt : null;
  const counts = record && status === 'running' && sessionCounts({ durationMs, error, ...sessionStats() });
  if (startedAt) await setState({ startedAt: null });
  lookahead?.stop();
  lookahead = null;
  if (scoutTabId != null) await chrome.tabs.remove(scoutTabId).catch(() => {});

  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' }).catch(() => {});
    await chrome.offscreen.closeDocument().catch(() => {});
  }
  await setState({ tabId: null, scoutTabId: null, mode: null, language: null, status: 'idle', startedAt: null, lag: 0, delayed: false, error: null });
  await sendToTab(tabId, { type: 'overlay-stop' });
  if (record) await endQuality();
  if (counts) await recordSession(durationMs);
}

let stopRequests = 0;

function requestStop() {
  stopRequests += 1;
  quality.userStopped();
  return stop();
}

async function restart() {
  await Promise.allSettled([starting, stopping]);
  const { tabId, status, startedAt } = await getState();
  if (status !== 'running' || tabId == null) return { restarted: false };
  const stopsBefore = stopRequests;
  await stop(false);
  if (stopRequests !== stopsBefore) {
    await endQuality();
    return { restarted: false };
  }
  try {
    await start(tabId, startedAt);
  } catch (err) {
    await endQuality();
    throw err;
  }
  return { restarted: true };
}

async function forwardTranslateTo(translateTo) {
  const { tabId, status } = await getState();
  if (status === 'running') await sendToTab(tabId, { type: 'translate-to', translateTo });
}

async function relayStatus(msg) {
  if (msg.error) recordError(SOURCE.LIVE, msg.error);
  const { tabId } = await setState({ lag: msg.lag, delayed: msg.delayed, error: msg.error });
  return sendToTab(tabId, { type: 'status', lag: msg.lag, delayed: msg.delayed, error: msg.error });
}

function routeLookahead(msg, fromTab) {
  if (!lookahead) return;
  const fromMain = fromTab === lookahead.mainTabId;
  const fromScout = fromTab === lookahead.scoutTabId;
  if (msg.type === 'main-state' && fromMain) lookahead.onMainState(msg);
  else if (msg.type === 'show-scout' && fromMain) return lookahead.showScout();
  else if (msg.type === 'scout-state' && fromScout) lookahead.onScoutState(msg);
  else if (msg.type === 'scout-audio' && fromScout) lookahead.onScoutAudio(msg);
}

async function handle(msg, sender) {
  const fromTab = sender.tab?.id;
  switch (msg.type) {
    case 'start':
      note(changes.started);
      return start(msg.tabId);
    case 'stop':
      return requestStop();
    case 'debug':
      return { lookahead: lookahead?.debugInfo() ?? null };
    case 'restart':
      return restart();

    case 'llm-translate': {
      const settings = await loadSettings();
      const language = msg.source ?? settings.language;
      return { translation: await translateWithLlm({ ...settings, language }, msg) };
    }

    case 'language':
      return announceLanguage(msg.language);

    case 'timing':
      noteTiming(msg.timing);
      await setState({ timing: msg.timing });
      return;

    case 'translate-to':
      return forwardTranslateTo(msg.translateTo);

    case 'caption': {
      const counting = noteSubtitles();
      const { tabId } = await getState();
      await sendToTab(tabId, { type: 'caption', text: msg.text, src: msg.src });
      return counting;
    }
    case 'status':
      return relayStatus(msg);

    case 'main-state':
    case 'scout-state':
    case 'scout-audio':
    case 'show-scout':
      return routeLookahead(msg, fromTab);
    case 'helper-status': {
      if (msg.state !== HELPER.CONNECTED) return note(changes.helperFailed(helperStatusCode(msg.state, msg.error)));
      const backend = helperBackend(msg);
      return Promise.all([note(changes.helperReplied), backend && note(changes.backend(backend, false)), noteHelperHardware(msg.info)]);
    }
    case 'report-error':
      recordError(msg.source, msg.message);
      return;
    default:
      return null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.target !== 'background') return;
  handle(msg, sender).then(
    (result) => sendResponse({ ok: true, ...result }),
    (err) => {
      recordError(msg.type, err);
      sendResponse({ ok: false, error: err.message });
    },
  );
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (lookahead && tabId === lookahead.scoutTabId && change.status === 'complete') {
    lookahead.injectScout().catch(() => {});
  }
});

chrome.tabs.onActivated.addListener(({ tabId, windowId }) => lookahead?.onTabActivated(tabId, windowId));

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const { tabId: mainTabId, scoutTabId } = await getState();
  if (tabId === mainTabId) await requestStop();
  else if (tabId === scoutTabId) await stop();
});

getState()
  .then((state) => {
    if (state.status === 'running' && state.mode === MODE.LOOKAHEAD && !lookahead) {
      recordError(SOURCE.LOOKAHEAD, ERROR_CODE.WORKER_RESTARTED);
      return stop(false);
    }
    if (state.status === 'starting' && !starting) return setState({ status: 'idle' });
    return null;
  })
  .catch((err) => recordError('background', err));

async function closeStrayLookaheadTabs() {
  const groups = [
    ...(await chrome.tabGroups.query({ title: 'Titl' })),
    ...(await chrome.tabGroups.query({ title: 'Transcriber' })),
  ];
  for (const group of groups) {
    const tabs = await chrome.tabs.query({ groupId: group.id });
    await chrome.tabs.remove(tabs.map((t) => t.id)).catch(() => {});
  }
}

async function setUninstallPage() {
  const { version, homepage_url: homepage } = chrome.runtime.getManifest();
  const { os } = await chrome.runtime.getPlatformInfo();
  const diagnostics = diagnosticParams((await loadDiagnostics()) ?? (await seedNow()), browserVersion(self.navigator));
  await chrome.runtime.setUninstallURL(uninstallUrl(homepage, uiLocale(), { version, os, ...diagnostics }));
}

function onBrowserReady() {
  return Promise.allSettled([closeStrayLookaheadTabs(), setUninstallPage()]);
}

async function welcome({ reason }) {
  if (reason !== chrome.runtime.OnInstalledReason.INSTALL) return;
  await chrome.tabs.create({ url: chrome.runtime.getURL(WELCOME_PAGE) });
}

chrome.runtime.onInstalled.addListener(onBrowserReady);
chrome.runtime.onInstalled.addListener(welcome);
chrome.runtime.onStartup.addListener(onBrowserReady);
