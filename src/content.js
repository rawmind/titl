(() => {
  if (window.__chromeTranscriber?.alive()) return;
  window.__chromeTranscriber = { alive: () => Boolean(chrome.runtime?.id) };

  const LIVE_CLEAR_AFTER_MS = 6000;
  const LIVE_MAX_CHARS = 220;
  const CUE_HOLD_SEC = 0.6;
  const JOIN_TOLERANCE_SEC = 0.5;
  const TICK_MS = 100;
  const REPORT_MS = 500;
  const TRANSLATOR_SOURCE_FALLBACK = { sr: 'hr', bs: 'hr' };
  const LLM_CONTEXT_BEFORE = 4;
  const CHROME_TRANSLATE_TIMEOUT_MS = 10000;
  const TRANSLATOR_INSTALL_TIMEOUT_MS = 60000;
  const TRANSLATOR_SETTING_UP = /Unable to create translator|service count exceeded/i;
  const TRANSLATOR_RETRY_MS = 15000;
  const REVEAL_KEY = 'v';
  const HIDE_KEY = 'h';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const AUTO = 'auto';
  const ENGINE_LLM = 'llm';
  const MODE_LOOKAHEAD = 'lookahead';
  const MODE_LIVE = 'live';
  const SCOUT_AD_NOTE_LEAD_SEC = 15;
  const SCOUT_AD_EXPIRE_MS = 12000;
  const RUN_OUT_SEC = 0.6;
  const RUN_OUT_MAX_SHARE = 0.7;
  const END_TOLERANCE_SEC = 1;
  const CATCH_UP_MIN_SEC = 0.1;
  const FAILURE_RESUME_MS = 5000;
  const PRESS_PLAY_MS = 1000;
  const PLAY_KEYS = new Set(['k', ' ', 'Enter', 'MediaPlayPause', 'MediaPlay']);
  const POINTER_PRESS = 'pointerdown';
  const KEY_PRESS = 'keydown';
  const PRESS_EVENTS = [POINTER_PRESS, KEY_PRESS];
  const NOTICE_NO_SPEECH = 'noSpeechYet';
  const READY = Object.freeze({ AT_END: 'end', LAST_PART: 'lastPart', LEAD: 'lead' });
  const PAGE_EVENT = Object.freeze({
    PRESS: 'press',
    WAIT_START: 'wait-start',
    WAIT_END: 'wait-end',
    RESUME: 'resume',
    CUES: 'cues',
    HOLD: 'hold',
  });
  const WAIT_END = Object.freeze({ USER: 'user', FAILURE: 'failure', LOAD: 'load' });
  const VIDEO_EVENTS = ['seeking', 'seeked', 'play', 'pause', 'playing', 'ended', 'loadstart', 'ratechange'];
  const PAGE_EVENTS_MAX = 300;
  const t = (key, ...subs) => chrome.i18n?.getMessage(key, subs.map(String)) || key;

  let root = null;
  let primaryEl = null;
  let secondaryEl = null;
  let badgeEl = null;
  let badgeTextEl = null;
  let skipLinkEl = null;
  let resizeObserver = null;
  let statusText = '';
  let translationNotice = '';
  let lookaheadNotice = '';
  let transcriptionSlow = false;
  let errorShown = false;
  let stallShown = false;
  let failedAt = null;

  let liveOriginal = '';
  let liveTranslation = '';
  let liveHistory = [];
  let liveClearTimer = null;

  let mode = null;
  let options = null;
  let timer = null;
  let cueVideoId = null;
  let cues = [];
  let coverage = [];
  let lastReport = 0;
  let attachedVideo = null;
  let waiting = false;
  let ranOut = false;
  let playOnFrom = null;
  let holdUntil = 0;
  let resumingByUs = false;
  let pressedAt = null;
  let checkOnPlay = false;
  let lastCuesAt = null;
  let cuesMessages = 0;
  let lastHoldMs = null;
  let scoutAd = false;
  let scoutAdAt = 0;
  let scoutSkippable = false;
  let pageEvents = [];
  let notedHold = 0;

  let revealed = false;
  let hintEl = null;
  let hidden = false;
  let toggleEl = null;

  let translator = null;
  let translationGen = 0;
  let translateChain = Promise.resolve();
  let cueJob = null;
  let skipTranslationWait = false;
  let removeGestureListeners = null;

  const findPlayer = () => document.querySelector('#movie_player') ?? document.querySelector('.html5-video-player');
  const getVideo = () => findPlayer()?.querySelector('video') ?? null;
  const isAd = () => {
    const player = findPlayer();
    return player !== null && player.classList.contains('ad-showing');
  };

  function getVideoId() {
    const url = new URL(location.href);
    if (url.pathname === '/watch') return url.searchParams.get('v');
    return url.pathname.match(/^\/(?:shorts|live)\/([\w-]{11})/)?.[1] ?? null;
  }

  function isLive() {
    const badge = document.querySelector('.ytp-live-badge');
    return !Number.isFinite(getVideo()?.duration) || Boolean(badge && badge.offsetParent !== null);
  }

  function ensureOverlay() {
    const player = findPlayer();
    if (!player) return null;
    if (!root) {
      root = document.createElement('div');
      root.className = 'ct-overlay';
      const box = document.createElement('div');
      box.className = 'ct-text';
      const secondary = document.createElement('div');
      secondary.className = 'ct-secondary';
      secondaryEl = document.createElement('span');
      secondary.append(secondaryEl);
      const primary = document.createElement('div');
      primary.className = 'ct-primary';
      primaryEl = document.createElement('span');
      primary.append(primaryEl);
      primary.addEventListener('click', (e) => {
        if (!root?.classList.contains('ct-blurrable')) return;
        e.preventDefault();
        e.stopPropagation();
        toggleReveal();
      });
      const keepClick = (e) => {
        if (root?.classList.contains('ct-blurrable')) e.stopPropagation();
      };
      for (const type of ['pointerdown', 'mousedown', 'dblclick']) primary.addEventListener(type, keepClick);
      hintEl = document.createElement('div');
      hintEl.className = 'ct-hint';
      box.append(secondary, primary, hintEl);
      badgeEl = document.createElement('div');
      badgeEl.className = 'ct-badge';
      badgeEl.dir = 'auto';
      badgeTextEl = document.createElement('span');
      badgeTextEl.className = 'ct-badge-text';
      skipLinkEl = document.createElement('button');
      skipLinkEl.type = 'button';
      skipLinkEl.className = 'ct-badge-link';
      skipLinkEl.textContent = t('openScoutToSkip');
      skipLinkEl.hidden = true;
      skipLinkEl.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        skipLinkEl.blur();
        sendToBackground({ type: 'show-scout' });
      });
      for (const type of ['pointerdown', 'mousedown', 'dblclick', 'keydown', 'keyup', 'keypress']) skipLinkEl.addEventListener(type, (e) => e.stopPropagation());
      badgeEl.append(badgeTextEl, skipLinkEl);
      root.append(badgeEl, box);
    }
    ensureToggle(player);
    if (root.parentElement !== player) {
      player.append(root);
      resizeObserver?.disconnect();
      resizeObserver = new ResizeObserver(() => {
        const scale = (options?.subtitleSize ?? 100) / 100;
        const size = Math.max(14, Math.min(44, player.clientHeight * 0.045)) * scale;
        root.style.setProperty('--ct-font-size', `${size}px`);
      });
      resizeObserver.observe(player);
    }
    return root;
  }

  function svg(tag, attrs) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    return el;
  }

  function createToggle() {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ytp-button ct-toggle';
    const icon = svg('svg', { viewBox: '0 0 36 36', width: '100%', height: '100%', fill: 'none', stroke: '#fff', 'stroke-width': '2', 'stroke-linecap': 'round' });
    icon.append(
      svg('rect', { x: '8', y: '11', width: '20', height: '14', rx: '2.5' }),
      svg('path', { d: 'M12 16h5M20 16h4M12 20h8M23 20h1' }),
      svg('line', { class: 'ct-slash', x1: '7', y1: '27', x2: '29', y2: '9' }),
    );
    button.append(icon);
    button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleHidden();
    });
    return button;
  }

  function ensureToggle(player) {
    const controls = player.querySelector('.ytp-right-controls');
    if (!controls) return;
    toggleEl ??= createToggle();
    if (toggleEl.parentElement !== controls) controls.prepend(toggleEl);
    applyHidden();
  }

  function applyHidden() {
    root?.classList.toggle('ct-hidden', hidden);
    updateHint();
    if (!toggleEl) return;
    const label = `${t(hidden ? 'showSubtitles' : 'hideSubtitles')} (${HIDE_KEY.toUpperCase()})`;
    if (toggleEl.title === label) return;
    toggleEl.title = label;
    toggleEl.setAttribute('aria-label', label);
    toggleEl.setAttribute('aria-pressed', String(hidden));
    toggleEl.classList.toggle('ct-off', hidden);
  }

  function toggleHidden() {
    hidden = !hidden;
    applyHidden();
    return true;
  }

  function setText(primary, secondary = '', isTranslation = false) {
    if (!ensureOverlay()) return;
    if (primaryEl.textContent !== primary) primaryEl.textContent = primary;
    if (secondaryEl.textContent !== secondary) secondaryEl.textContent = secondary;
    root.classList.toggle('ct-visible', Boolean(primary || secondary));
    root.classList.toggle('ct-dual', Boolean(secondary));
    root.classList.toggle('ct-blurrable', Boolean(options?.blurTranslation && isTranslation && primary));
    applyReveal();
  }

  function applyReveal() {
    if (!root) return;
    const blurrable = root.classList.contains('ct-blurrable');
    root.classList.toggle('ct-blurred', blurrable && !revealed);
    updateHint();
  }

  function updateHint() {
    if (!hintEl) return;
    const text = hidden
      ? `${HIDE_KEY.toUpperCase()} · ${t('reveal')}`
      : `${REVEAL_KEY.toUpperCase()} · ${t(revealed ? 'hide' : 'reveal')}`;
    if (hintEl.textContent !== text) hintEl.textContent = text;
  }

  function toggleReveal() {
    if (!options?.blurTranslation) return false;
    revealed = !revealed;
    applyReveal();
    return true;
  }

  function isKey(e, letter) {
    const key = (e.key ?? '').toLowerCase();
    if (key === letter) return true;
    return e.code === `Key${letter.toUpperCase()}` && key.length === 1 && !/[a-z]/.test(key);
  }

  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const target = e.target;
    if (target?.isContentEditable || /^(input|textarea|select)$/i.test(target?.tagName ?? '')) return;
    const handled = isKey(e, HIDE_KEY) ? toggleHidden() : isKey(e, REVEAL_KEY) && toggleReveal();
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  function ownControl(target) {
    return (root?.contains(target) ?? false) || (toggleEl?.contains(target) ?? false);
  }

  function onPress(e) {
    const mayPlay = e.type === KEY_PRESS ? PLAY_KEYS.has(e.key) : (findPlayer()?.contains(e.target) ?? false);
    if (!mayPlay || ownControl(e.target)) return;
    pressedAt = Date.now();
    noteEvent(PAGE_EVENT.PRESS);
  }

  function noteEvent(type, fields = {}) {
    if (mode !== MODE_LOOKAHEAD) return;
    pageEvents.push({ at: Date.now(), type, ...fields });
    if (pageEvents.length > PAGE_EVENTS_MAX) pageEvents.shift();
  }

  function takeEvents() {
    const taken = pageEvents;
    pageEvents = [];
    return taken;
  }

  function playbackFields(video) {
    return { time: video.currentTime, paused: video.paused, rate: video.playbackRate };
  }

  function pressedPlay() {
    return pressedAt !== null && Date.now() - pressedAt <= PRESS_PLAY_MS;
  }

  function updateBadge() {
    if (mode === null || !ensureOverlay()) return;
    const text = waiting ? waitingText() : translationNotice || statusText || scoutAdNote() || lookaheadNotice;
    const aboutAd = waiting ? adInTitlTab() : text !== '' && text === scoutAdNote();
    const canSkip = aboutAd && scoutSkippable;
    if (badgeTextEl.textContent !== text) badgeTextEl.textContent = text;
    if (skipLinkEl.hidden === canSkip) skipLinkEl.hidden = !canSkip;
    badgeEl.classList.toggle('ct-visible', text !== '');
    root.classList.toggle('ct-skip-shown', canSkip);
  }

  function waitingText() {
    if (adInTitlTab()) return t('preparingDuringAd');
    return statusText || lookaheadNotice || (waitsForSlowTranscription() ? t('transcriptionSlow') : t('preparingSubtitles'));
  }

  function waitsForSlowTranscription() {
    const video = getVideo();
    return transcriptionSlow && video !== null && transcribedAhead(video.currentTime) < options.minLeadSec;
  }

  function adInTitlTab() {
    return scoutAd && Date.now() - scoutAdAt < SCOUT_AD_EXPIRE_MS;
  }

  function scoutAdNote() {
    const video = getVideo();
    if (!adInTitlTab() || mode !== MODE_LOOKAHEAD || !video || isAd()) return '';
    const ahead = transcribedAhead(video.currentTime);
    const toEnd = ahead >= 0 && Number.isFinite(video.duration) && video.currentTime + ahead >= video.duration - 1;
    if (toEnd || ahead >= SCOUT_AD_NOTE_LEAD_SEC) return '';
    return t('scoutAdLate');
  }

  function showStatus({ lag, delayed, error }) {
    if (error) statusText = `⚠ ${error}`;
    else if (delayed) statusText = t('delayed', Math.round(lag));
    else statusText = '';
    errorShown = typeof error === 'string' && error !== '';
    noteFailure();
    updateBadge();
  }

  function showLookaheadNotice(key) {
    lookaheadNotice = key ? t(key) : '';
    stallShown = lookaheadNotice !== '' && key !== NOTICE_NO_SPEECH;
    noteFailure();
    updateBadge();
  }

  function noteFailure() {
    if (errorShown || stallShown) failedAt ??= Date.now();
    else failedAt = null;
  }

  function setTranslationNotice(text) {
    translationNotice = text;
    updateBadge();
  }

  async function pickTranslatorPair(language, target) {
    for (const source of [language, TRANSLATOR_SOURCE_FALLBACK[language]]) {
      if (!source || source === target) continue;
      const pair = { sourceLanguage: source, targetLanguage: target };
      const availability = await Translator.availability(pair);
      if (availability !== 'unavailable') return { ...pair, availability };
    }
    return null;
  }

  const llmTranslator = {
    async translate(text, context = {}) {
      const opts = options;
      const res = await chrome.runtime.sendMessage({ target: 'background', type: 'llm-translate', text, source: opts.language, ...context });
      if (options !== opts) throw new Error('stopped');
      if (!res?.ok) {
        setTranslationNotice(t('translationUnavailable', res?.error ?? 'no response'));
        throw new Error(res?.error);
      }
      if (translationNotice) setTranslationNotice('');
      return res.translation;
    },
    destroy() {},
  };

  async function setupTranslator() {
    const target = options.translateTo;
    if (!target) return;
    if (options.translationEngine === ENGINE_LLM) {
      translator = llmTranslator;
      return;
    }
    if (!('Translator' in self)) return setTranslationNotice(t('translationNeedsChrome'));
    if (options.language === AUTO) return;
    const pair = await pickTranslatorPair(options.language, target);
    if (!pair) return setTranslationNotice(t('cannotTranslateDevice', options.language, target));
    if (pair.availability === 'available') return createTranslator(pair);

    setTranslationNotice(t('clickToDownload'));
    const onGesture = () => {
      removeGestureListeners?.();
      createTranslator(pair);
    };
    window.addEventListener('pointerdown', onGesture, true);
    window.addEventListener('keydown', onGesture, true);
    removeGestureListeners = () => {
      window.removeEventListener('pointerdown', onGesture, true);
      window.removeEventListener('keydown', onGesture, true);
      removeGestureListeners = null;
    };
  }

  function setLanguage(language) {
    if (!options || !language || language === options.language) return;
    if (options.translationEngine === ENGINE_LLM) {
      options.language = language;
      return;
    }
    removeGestureListeners?.();
    translator?.destroy();
    translator = null;
    options = { ...options, language };
    setTranslationNotice('');
    setupTranslator().catch((err) => translationFailed(err.message));
  }

  function setTranslateTo(target) {
    if (!options || target === options.translateTo) return;
    removeGestureListeners?.();
    translator?.destroy();
    translator = cueJob = null;
    translationGen++;
    translateChain = Promise.resolve();
    skipTranslationWait = false;
    for (const cue of cues) {
      delete cue.translation;
      delete cue.translationFailed;
    }
    liveTranslation = '';
    liveHistory = [];
    options = { ...options, translateTo: target };
    setTranslationNotice('');
    if (mode === MODE_LIVE) renderLive();
    setupTranslator().catch((err) => translationFailed(err.message));
    maybeResume();
  }

  async function createTranslator({ sourceLanguage, targetLanguage }) {
    const opts = options;
    const stall = new AbortController();
    let stallTimer = null;
    try {
      setTranslationNotice(t('preparingTranslation'));
      const created = await Translator.create({
        sourceLanguage,
        targetLanguage,
        signal: stall.signal,
        monitor(m) {
          m.addEventListener('downloadprogress', (e) => {
            if (options !== opts) return;
            if (e.loaded < 1) return setTranslationNotice(t('downloadingTranslation', Math.round(e.loaded * 100)));
            setTranslationNotice(t('installingTranslation'));
            stallTimer ??= setTimeout(() => stall.abort(), TRANSLATOR_INSTALL_TIMEOUT_MS);
          });
        },
      });
      if (options !== opts) return created.destroy();
      translator = created;
      setTranslationNotice('');
      translateCues();
    } catch (err) {
      if (options !== opts) return;
      if (stall.signal.aborted) setTranslationNotice(t('translationStalled'));
      else if (TRANSLATOR_SETTING_UP.test(err.message)) {
        setTranslationNotice(t('translatorSettingUp'));
        setTimeout(() => {
          if (options === opts && !translator) setupTranslator().catch((e) => translationFailed(e.message));
        }, TRANSLATOR_RETRY_MS);
      }
      else translationFailed(err.message);
    } finally {
      clearTimeout(stallTimer);
    }
  }

  function translate(text, context = () => ({})) {
    const active = translator;
    const result = translateChain.then(() =>
      active === llmTranslator
        ? active.translate(text, context())
        : active.translate(text, { signal: AbortSignal.timeout(CHROME_TRANSLATE_TIMEOUT_MS) }),
    );
    translateChain = result.catch(() => {});
    return result;
  }

  function cueContext(cue) {
    const i = cues.indexOf(cue);
    if (i < 0) return {};
    return {
      before: cues.slice(Math.max(0, i - LLM_CONTEXT_BEFORE), i).map((c) => ({ text: c.src ?? c.text, translation: c.translation || '' })),
    };
  }

  function translationReady(cue) {
    return Boolean(cue.translation) || Boolean(cue.translationFailed);
  }

  function translateCues() {
    if (!translator || cueJob) return;
    const now = getVideo()?.currentTime ?? 0;
    const cue = cues.find((c) => c.translation == null && !c.translationFailed && c.end >= now - CUE_HOLD_SEC);
    if (!cue) return;
    const job = (cueJob = {});
    const gen = translationGen;
    cue.translation = '';
    translate(cue.src ?? cue.text, () => cueContext(cue))
      .then(
        (translated) => {
          if (gen !== translationGen) return;
          cue.translation = translated;
          if (translated) skipTranslationWait = false;
          else cue.translationFailed = skipTranslationWait = true;
        },
        () => {
          if (gen !== translationGen) return;
          cue.translation = null;
          cue.translationFailed = skipTranslationWait = true;
        },
      )
      .finally(() => {
        if (cueJob !== job) return;
        cueJob = null;
        maybeResume();
        translateCues();
      });
  }

  function trimTail(text, max) {
    if (text.length <= max) return text;
    return text.slice(text.indexOf(' ', text.length - max) + 1);
  }

  function renderLive() {
    if (translator && liveTranslation) {
      setText(liveTranslation, options.showOriginal ? liveOriginal : '', true);
    } else {
      setText(liveOriginal);
    }
  }

  function showLiveCaption(text, src) {
    const max = translator && options.showOriginal ? LIVE_MAX_CHARS / 2 : LIVE_MAX_CHARS;
    liveOriginal = trimTail(`${liveOriginal} ${text}`.trim(), max);
    renderLive();
    if (translator) {
      const source = src ?? text;
      const gen = translationGen;
      translate(source, () => ({ before: liveHistory.slice(-LLM_CONTEXT_BEFORE) })).then(
        (translated) => {
          if (gen !== translationGen) return;
          liveHistory = [...liveHistory.slice(1 - LLM_CONTEXT_BEFORE), { text: source, translation: translated }];
          liveTranslation = trimTail(`${liveTranslation} ${translated}`.trim(), max);
          renderLive();
        },
        () => {},
      );
    }
    clearTimeout(liveClearTimer);
    liveClearTimer = setTimeout(() => {
      liveOriginal = liveTranslation = '';
      setText('');
    }, LIVE_CLEAR_AFTER_MS);
  }

  function renderCue(cue) {
    if (!cue) return setText('');
    if (translator && cue.translation) {
      return setText(cue.translation, options.showOriginal ? cue.text : '', true);
    }
    setText(cue.text);
  }

  function resetCues(videoId) {
    cueVideoId = videoId;
    cues = [];
    coverage = [];
    checkOnPlay = true;
    ranOut = false;
    playOnFrom = null;
    holdUntil = 0;
    cueJob = null;
    skipTranslationWait = false;
    translateChain = Promise.resolve();
  }

  function rangeAt(time) {
    return coverage.find(([a, b]) => time >= a - JOIN_TOLERANCE_SEC && time <= b);
  }

  function transcribedAhead(time) {
    const range = rangeAt(time);
    return range ? range[1] - time : -1;
  }

  function coveredTo(time) {
    const range = rangeAt(time);
    if (!range) return null;
    let end = range[1];
    if (translator && !skipTranslationWait) {
      const pending = cues.find((c) => c.end >= time && c.start < end && !translationReady(c));
      if (pending) end = Math.max(time, pending.start);
    }
    return end;
  }

  function coveredAhead(time) {
    const end = coveredTo(time);
    return end === null ? -1 : end - time;
  }

  function cueAt(time) {
    let lo = 0;
    let hi = cues.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= time) {
        idx = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return idx >= 0 && time < cues[idx].end + CUE_HOLD_SEC ? cues[idx] : null;
  }

  function onCues(msg) {
    if (msg.videoId !== cueVideoId) {
      if (msg.videoId !== getVideoId()) return;
      resetCues(msg.videoId);
    }
    if (msg.cues.length) {
      cues.push(...msg.cues);
      cues.sort((a, b) => a.start - b.start);
      translateCues();
    }
    coverage = msg.coverage;
    holdUntil = Date.now() + (msg.holdMs ?? 0);
    lastCuesAt = Date.now();
    cuesMessages++;
    lastHoldMs = msg.holdMs ?? null;
    noteCues(msg.holdMs ?? 0);
    maybeResume();
  }

  function noteCues(holdMs) {
    const video = getVideo();
    if (!video) return;
    const time = video.currentTime;
    const end = coveredTo(time);
    noteEvent(PAGE_EVENT.CUES, end === null ? { time, holdMs } : { time, coveredTo: end, holdMs });
  }

  function readyBy({ currentTime, duration }) {
    const lastPart = duration - END_TOLERANCE_SEC;
    if (currentTime >= lastPart) return READY.AT_END;
    if (coveredTo(currentTime) >= lastPart) return READY.LAST_PART;
    if (coveredAhead(currentTime) >= options.minLeadSec) return READY.LEAD;
    return null;
  }

  function isReady(video) {
    return readyBy(video) !== null;
  }

  function translationPending(time) {
    const range = rangeAt(time);
    if (!range || translator === null || skipTranslationWait) return false;
    return cues.some((c) => c.end >= time && c.start < range[1] && !translationReady(c));
  }

  function msSince(at, now) {
    return at === null ? null : now - at;
  }

  function waitState(video) {
    const now = Date.now();
    const time = video.currentTime;
    const range = rangeAt(time);
    const reason = readyBy(video);
    return {
      waiting,
      ranOut,
      skipTranslationWait,
      resumingByUs,
      checkOnPlay,
      ready: reason !== null,
      readyBy: reason,
      time,
      coveredTo: coveredTo(time),
      transcribedAhead: transcribedAhead(time),
      range: range ? [...range] : null,
      ranges: coverage.length,
      holdLeftMs: Math.max(0, holdUntil - now),
      holdMs: lastHoldMs,
      lastCuesAgoMs: msSince(lastCuesAt, now),
      cuesMessages,
      playOnFrom,
      failedAgoMs: msSince(failedAt, now),
      errorShown,
      stallShown,
      pressedAgoMs: msSince(pressedAt, now),
      minLeadSec: options.minLeadSec,
      duration: video.duration,
      seeking: video.seeking,
      readyState: video.readyState,
      hidden: document.hidden,
      translationPending: translationPending(time),
    };
  }

  function pauseUntilReady(video, duringPlayback = false) {
    if (!options.minLeadSec || video.paused || isAd() || isReady(video)) return;
    waiting = true;
    ranOut = duringPlayback;
    lastReport = 0;
    noteEvent(PAGE_EVENT.WAIT_START, { time: video.currentTime, ranOut });
    video.pause();
    updateBadge();
  }

  function resume(video, why) {
    if (waiting) noteEvent(PAGE_EVENT.WAIT_END, { time: video.currentTime, why });
    noteEvent(PAGE_EVENT.RESUME, { time: video.currentTime, paused: video.paused });
    waiting = false;
    ranOut = false;
    updateBadge();
    resumingByUs = video.paused;
    video.play().catch(() => {
      resumingByUs = false;
    });
  }

  function maybeResume() {
    const video = getVideo();
    if (!waiting || !video) return;
    const reason = readyBy(video);
    if (reason === null) return;
    if (document.hidden || Date.now() >= holdUntil) return resume(video, reason);
    if (notedHold === holdUntil) return;
    notedHold = holdUntil;
    noteEvent(PAGE_EVENT.HOLD, { time: video.currentTime, holdLeftMs: holdUntil - Date.now() });
  }

  function runOutLimit(video) {
    return Math.min(RUN_OUT_SEC * video.playbackRate, RUN_OUT_MAX_SHARE * options.minLeadSec);
  }

  function transcriptionShort(time) {
    return transcribedAhead(time) < options.minLeadSec;
  }

  function playOn({ currentTime }) {
    if (!transcriptionShort(currentTime)) return;
    playOnFrom = currentTime + Math.max(0, transcribedAhead(currentTime));
  }

  function caughtUp(video) {
    const time = video.currentTime;
    return time + transcribedAhead(time) > playOnFrom + CATCH_UP_MIN_SEC && coveredAhead(time) > runOutLimit(video);
  }

  function watchWait(video) {
    maybeResume();
    if (!waiting || !ranOut || failedAt === null || Date.now() - failedAt < FAILURE_RESUME_MS) return;
    if (transcriptionShort(video.currentTime)) resume(video, WAIT_END.FAILURE);
  }

  function watchCoverage(video, cue) {
    if (!options.minLeadSec || isAd() || video.seeking) return;
    if (waiting) return watchWait(video);
    if (playOnFrom !== null && caughtUp(video)) playOnFrom = null;
    if (playOnFrom !== null || video.paused || video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return;
    const untranslated = cue && translator && !skipTranslationWait && !translationReady(cue);
    if (!untranslated && coveredAhead(video.currentTime) > runOutLimit(video)) return;
    if (failedAt === null || !transcriptionShort(video.currentTime)) pauseUntilReady(video, true);
  }

  function attachVideo(video) {
    attachedVideo = video;
    const active = () => mode === MODE_LOOKAHEAD && video === attachedVideo;
    for (const type of VIDEO_EVENTS) {
      video.addEventListener(type, () => {
        if (active()) noteEvent(type, playbackFields(video));
      });
    }
    video.addEventListener('seeked', () => {
      if (!active()) return;
      ranOut = false;
      playOnFrom = null;
      holdUntil = 0;
      pauseUntilReady(video);
    });
    video.addEventListener('play', () => {
      if (!active()) return;
      const ours = resumingByUs && !pressedPlay();
      resumingByUs = false;
      if (!ours && waiting) {
        noteEvent(PAGE_EVENT.WAIT_END, { time: video.currentTime, why: WAIT_END.USER });
        waiting = false;
        ranOut = false;
        skipTranslationWait = true;
        if (!isAd()) {
          checkOnPlay = false;
          playOn(video);
        }
        updateBadge();
      }
    });
    video.addEventListener('playing', () => {
      if (active() && checkOnPlay && !isAd()) {
        checkOnPlay = false;
        pauseUntilReady(video);
      }
    });
    video.addEventListener('loadstart', () => {
      if (!active()) return;
      if (!video.paused && waiting) noteEvent(PAGE_EVENT.WAIT_END, { time: video.currentTime, why: WAIT_END.LOAD });
      if (!video.paused) waiting = false;
      resumingByUs = waiting;
      pressedAt = null;
      checkOnPlay = true;
      ranOut = false;
      playOnFrom = null;
      holdUntil = 0;
      skipTranslationWait = false;
      updateBadge();
    });
  }

  function translationFailed(message) {
    setTranslationNotice(t('translationUnavailable', message));
    sendToBackground({ type: 'report-error', source: 'translation', message });
  }

  function sendToBackground(msg) {
    if (!chrome.runtime?.id) return stop();
    try {
      chrome.runtime.sendMessage({ target: 'background', ...msg }).catch(() => {});
    } catch {
      stop();
    }
  }

  function tick() {
    if (!chrome.runtime?.id) return stop();
    const video = getVideo();
    if (!video) return;
    if (video !== attachedVideo) attachVideo(video);
    const videoId = getVideoId();
    if (videoId !== cueVideoId) resetCues(videoId);
    if (checkOnPlay && !video.paused && !isAd() && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
      checkOnPlay = false;
      pauseUntilReady(video);
    }

    updateBadge();
    const cue = isAd() ? null : cueAt(video.currentTime + options.showEarlySec);
    renderCue(cue);
    translateCues();
    watchCoverage(video, cue);

    if (Date.now() - lastReport >= REPORT_MS) {
      lastReport = Date.now();
      sendToBackground({
        type: 'main-state',
        videoId,
        time: video.currentTime,
        paused: video.paused,
        seeking: video.seeking,
        rate: video.playbackRate,
        duration: video.duration,
        ad: isAd(),
        wait: waitState(video),
        events: takeEvents(),
        sentAt: Date.now(),
      });
    }
  }

  function start(newMode, opts) {
    stop();
    mode = newMode;
    options = opts;
    revealed = false;
    hidden = false;
    window.addEventListener('keydown', onKeyDown, true);
    for (const type of PRESS_EVENTS) window.addEventListener(type, onPress, true);
    ensureOverlay();
    setupTranslator().catch((err) => translationFailed(err.message));
    if (mode !== MODE_LOOKAHEAD) return;
    resetCues(getVideoId());
    timer = setInterval(tick, TICK_MS);
  }

  function stop() {
    window.removeEventListener('keydown', onKeyDown, true);
    for (const type of PRESS_EVENTS) window.removeEventListener(type, onPress, true);
    clearInterval(timer);
    clearTimeout(liveClearTimer);
    removeGestureListeners?.();
    translator?.destroy();
    if (waiting) getVideo()?.play().catch(() => {});
    timer = options = mode = translator = cueJob = null;
    skipTranslationWait = false;
    translateChain = Promise.resolve();
    waiting = false;
    ranOut = false;
    playOnFrom = null;
    holdUntil = 0;
    resumingByUs = false;
    pressedAt = null;
    errorShown = false;
    stallShown = false;
    failedAt = null;
    lastCuesAt = null;
    cuesMessages = 0;
    lastHoldMs = null;
    scoutAd = false;
    scoutAdAt = 0;
    scoutSkippable = false;
    pageEvents = [];
    notedHold = 0;
    transcriptionSlow = false;
    liveOriginal = liveTranslation = statusText = translationNotice = lookaheadNotice = '';
    liveHistory = [];
    resizeObserver?.disconnect();
    root?.remove();
    toggleEl?.remove();
    toggleEl = null;
    root = primaryEl = secondaryEl = badgeEl = badgeTextEl = skipLinkEl = hintEl = resizeObserver = null;
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    switch (msg.type) {
      case 'ping':
        sendResponse({ ok: true });
        break;
      case 'info': {
        const video = getVideo();
        sendResponse({ videoId: getVideoId(), time: video?.currentTime ?? 0, live: isLive() });
        break;
      }
      case 'overlay-start':
        start(msg.mode, msg.options);
        break;
      case 'overlay-stop':
        stop();
        break;
      case 'caption':
        if (options) showLiveCaption(msg.text, msg.src);
        break;
      case 'cues':
        if (mode === MODE_LOOKAHEAD) onCues(msg);
        break;
      case 'status':
        showStatus(msg);
        break;
      case 'notice':
        if (mode === MODE_LOOKAHEAD) showLookaheadNotice(msg.notice);
        break;
      case 'slow':
        transcriptionSlow = mode === MODE_LOOKAHEAD && msg.slow;
        updateBadge();
        break;
      case 'scout-ad':
        scoutAd = msg.ad;
        scoutAdAt = Date.now();
        scoutSkippable = msg.skippable;
        updateBadge();
        break;
      case 'language':
        setLanguage(msg.language);
        break;
      case 'translate-to':
        setTranslateTo(msg.translateTo);
        break;
      default:
        break;
    }
  });
})();
