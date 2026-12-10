import { AUTO, MODE, loadSettings } from './settings.js';
import { languageName, languageOptions, translationOptions } from './languages.js';
import { localizePage, t, uiLocale } from './i18n.js';
import { HELPER_MISSING, HOST_NAME, isHelperMissing, isServerUp } from './server.js';
import { debouncedRunner } from './debounce.js';
import { spokenView } from './spoken.js';
import { needsHelper } from './helper.js';
import { WELCOME_PAGE } from './site.js';
import { REPORT_HASH, RATING_KEY, finish, recentError, reported, reviewsUrl, shouldAsk } from './rating.js';

localizePage();

const $ = (id) => document.getElementById(id);

let running = false;
let status;
let helperMissing = false;
let session;
let toggling = false;

const RESTART_AFTER_MS = 500;

function render(state) {
  status = state?.status;
  running = status === 'running';
  if (running) helperMissing = false;
  renderHelper();
  renderToggle();
  $('toggleLabel').textContent = t(running ? 'stopSubtitles' : 'startSubtitles');
  $('toggle').classList.toggle('is-running', running);
  const line = $('status');
  line.classList.toggle('running', running && !state.error);
  line.classList.toggle('error', Boolean(running && state.error));
  let text;
  if (state?.status === 'starting') text = t('starting');
  else if (!running) text = t('idle');
  else if (state.error) text = t('errorPrefix', state.error);
  else if (state.delayed) text = t('runningDelayed', Math.round(state.lag));
  else text = t(state.mode === MODE.LOOKAHEAD ? 'runningLookahead' : 'runningLive');
  $('statusText').textContent = text;
}

function showError(text) {
  $('status').classList.add('error');
  $('statusText').textContent = text;
}

function renderHelper() {
  const needed = needsHelper({ missing: helperMissing, status });
  $('helper').hidden = !needed;
  $('toggle').classList.toggle('quiet', needed);
}

function showHelperMissing() {
  helperMissing = !running;
  renderHelper();
}

function pointAtHelper() {
  showHelperMissing();
  $('installHelper').focus();
  $('helper').animate({ boxShadow: ['0 0 0 4px var(--accent)', '0 0 0 0 transparent'] }, { duration: 500, iterations: 2 });
}

function showStartError(error) {
  if (error === HELPER_MISSING) pointAtHelper();
  else showError(t('errorPrefix', error));
}

function renderToggle() {
  $('toggle').disabled = toggling || status === 'starting';
}

async function toggle() {
  toggling = true;
  renderToggle();
  try {
    if (running) {
      await chrome.runtime.sendMessage({ target: 'background', type: 'stop' });
      return;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url?.startsWith('https://www.youtube.com/')) {
      showError(t('openYouTubeFirst'));
      return;
    }
    const res = await chrome.runtime.sendMessage({ target: 'background', type: 'start', tabId: tab.id });
    if (!res?.ok) showStartError(res?.error ?? 'unknown');
  } finally {
    toggling = false;
    renderToggle();
  }
}

$('toggle').addEventListener('click', toggle);
$('options').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.runtime.openOptionsPage();
});

const settings = await loadSettings();

function renderLanguages(state) {
  session = state;
  const { auto, detected } = spokenView(settings.language, state);
  $('detected').textContent = detected ? t('detectedLanguage', languageName(detected, uiLocale())) : '';
  $('detected').hidden = !detected;
  $('spoken').value = settings.language;
  $('spokenHint').hidden = !auto;
  if (auto) $('spoken').setAttribute('aria-describedby', 'spokenTip');
  else $('spoken').removeAttribute('aria-describedby');
}

const restarter = debouncedRunner(async () => {
  try {
    const res = await chrome.runtime.sendMessage({ target: 'background', type: 'restart' });
    if (res?.error) showStartError(res.error);
  } catch (err) {
    showStartError(err.message);
  }
}, RESTART_AFTER_MS);

async function changeSpoken() {
  const language = $('spoken').value;
  settings.language = language;
  renderLanguages(session);
  const stored = await loadSettings();
  await chrome.storage.local.set({ settings: { ...stored, language } });
  restarter.schedule();
}

async function checkHelperUpdate() {
  if (!settings.autoStartServer) return;
  let res;
  try {
    res = await chrome.runtime.sendNativeMessage(HOST_NAME, { cmd: 'checkUpdate' });
  } catch (err) {
    if (isHelperMissing(err.message) && !(await isServerUp(settings.serverUrl))) showHelperMissing();
    return;
  }
  if (res?.status !== 'update') return;
  $('updateText').textContent = t('helperUpdateAvailable', res.latest);
  $('updateNotes').replaceChildren(
    ...(res.notes ?? []).map((note) => Object.assign(document.createElement('li'), { textContent: note })),
  );
  $('updateNotesLink').href = res.url;
  $('update').hidden = false;
}

async function updateHelper() {
  const button = $('updateButton');
  button.disabled = true;
  $('updateText').textContent = t('updatingHelper');
  try {
    const res = await chrome.runtime.sendNativeMessage(HOST_NAME, { cmd: 'update' });
    if (res?.status !== 'updated') throw new Error(res?.error ?? 'unknown');
    $('updateText').textContent = t('helperUpdated', res.version);
    $('updateNotes').replaceChildren();
    button.hidden = true;
  } catch (err) {
    $('updateText').textContent = t('helperUpdateFailed', err.message);
    button.disabled = false;
  }
}

async function changeTranslateTo() {
  const translateTo = $('target').value;
  const stored = await loadSettings();
  await chrome.storage.local.set({ settings: { ...stored, translateTo } });
  settings.translateTo = translateTo;
  await chrome.runtime.sendMessage({ target: 'background', type: 'translate-to', translateTo }).catch(() => {});
}

$('spoken').add(new Option(t('detectLanguage'), AUTO));
for (const { code, name } of languageOptions(uiLocale())) $('spoken').add(new Option(name, code));
const spokenOptions = [...$('spoken').options].map((o) => o.value);
if (!spokenOptions.includes(settings.language)) $('spoken').add(new Option(languageName(settings.language, uiLocale()), settings.language));
$('spoken').addEventListener('change', changeSpoken);
window.addEventListener('pagehide', restarter.flush);
for (const { code, name } of translationOptions(uiLocale())) $('target').add(new Option(name, code));
$('target').value = settings.translateTo;
$('target').addEventListener('change', changeTranslateTo);

$('installHelper').addEventListener('click', () => chrome.tabs.create({ url: chrome.runtime.getURL(WELCOME_PAGE) }));
$('updateButton').addEventListener('click', updateHelper);

async function closeRating(next = finish) {
  const stored = (await chrome.storage.local.get(RATING_KEY))[RATING_KEY];
  await chrome.storage.local.set({ [RATING_KEY]: next(stored) });
  $('rate').hidden = true;
}

async function showRating(state) {
  if (state?.error) return;
  const { errors } = await chrome.storage.session.get('errors');
  if (recentError(errors)) return;
  const stored = (await chrome.storage.local.get(RATING_KEY))[RATING_KEY];
  if (shouldAsk(stored)) $('rate').hidden = false;
}

const reportPage = () => chrome.runtime.getURL(`${chrome.runtime.getManifest().options_ui.page}#${REPORT_HASH}`);

for (const [button, next, url] of [[$('rateNow'), finish, reviewsUrl], [$('rateProblem'), reported, reportPage]]) {
  button.addEventListener('click', async () => {
    await closeRating(next);
    await chrome.tabs.create({ url: url() });
  });
}
$('rateDismiss').addEventListener('click', () => closeRating());

const initial = (await chrome.storage.session.get('state')).state;
render(initial);
renderLanguages(initial);
checkHelperUpdate();
showRating(initial);
chrome.storage.local.onChanged.addListener(({ settings: changed }) => {
  if (!changed?.newValue) return;
  Object.assign(settings, changed.newValue);
  $('target').value = settings.translateTo;
  renderLanguages(session);
});
chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.state) {
    render(changes.state.newValue);
    renderLanguages(changes.state.newValue);
  }
});
