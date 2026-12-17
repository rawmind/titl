import { pauseButton, playDemo } from './demo.js';
import { localizePage, t, uiLocale } from './i18n.js';
import { puzzleIcon } from './puzzle.js';
import { HELPER, allowCommand, helperStatus } from './helper.js';
import { WINDOWS, WINDOWS_HELPER_URL, installUrl } from './site.js';
import { pickHelperHardware } from './hardware.js';

const CHECK_EVERY_MS = 3000;

const DEMO = { MENU: 'menu', PINNED: 'pinned', POPUP: 'popup', PLAYING: 'playing', WARNING: 'warning', MORE: 'more', INSTALLED: 'installed' };
const PIN_STEPS = [
  { click: '.extensions', state: DEMO.MENU },
  { click: '.pin', state: DEMO.PINNED },
];
const START_STEPS = [
  { click: '.titl', state: DEMO.POPUP },
  { click: '.start', state: DEMO.PLAYING },
];
const WINDOWS_STEPS = [
  { click: '.exe', state: DEMO.WARNING, times: 2 },
  { click: '.more-info', state: DEMO.MORE },
  { click: '.run', state: DEMO.INSTALLED },
];

localizePage();

const $ = (id) => document.getElementById(id);

let connected = false;
let checking = false;
let pinned = false;
let windows = false;

function showConnected() {
  connected = true;
  $('helperStep').classList.add('done');
  $('helperSetup').hidden = true;
  $('helperCommand').hidden = true;
  $('helperStatusText').textContent = t('helperConnected');
  $('youtube').className = 'cta';
}

function helperText(state, error) {
  if (state === HELPER.BROKEN) return t('helperBroken', error);
  if (state === HELPER.FORBIDDEN) return t('helperForbidden', '');
  return t('helperWaiting');
}

async function check() {
  if (connected || checking || document.hidden) return;
  checking = true;
  try {
    const { state, error, info } = await helperStatus();
    reportHelperStatus(state, error, info);
    if (state === HELPER.CONNECTED) return showConnected();
    const text = helperText(state, error);
    $('helperCommand').hidden = state !== HELPER.FORBIDDEN;
    if ($('helperStatusText').textContent !== text) $('helperStatusText').textContent = text;
  } finally {
    checking = false;
  }
}

let reportedHelperState = null;

function reportHelperStatus(state, error, info) {
  if (state === reportedHelperState) return;
  reportedHelperState = state;
  chrome.runtime.sendMessage({ target: 'background', type: 'helper-status', state, error, gpu: info?.gpu, info: pickHelperHardware(info) }).catch(() => {});
}

async function showPin() {
  const { isOnToolbar } = await chrome.action.getUserSettings();
  pinned = isOnToolbar;
  $('pin').hidden = pinned;
  $('browserDemo').classList.toggle('on-toolbar', pinned);
}

function refresh() {
  return Promise.all([check(), showPin()]);
}

async function showSetup() {
  const { os } = await chrome.runtime.getPlatformInfo();
  windows = os === WINDOWS;
  $('helperCommand').textContent = allowCommand(os, chrome.runtime.id);
  $('download').href = WINDOWS_HELPER_URL;
  $('windows').hidden = !windows;
  $('steps').href = installUrl(chrome.runtime.getManifest().homepage_url, uiLocale(), os);
  if (!windows) $('steps').className = 'cta';
}

function startDemos() {
  const [moreInfo, runAnyway] = $('windowsText').querySelectorAll('strong');
  $('moreInfo').textContent = moreInfo.textContent;
  $('runAnyway').textContent = runAnyway.textContent;
  const labels = { pause: t('pauseAnimation'), play: t('playAnimation') };
  pauseButton($('windowsPause'), $('windowsDemo'), labels);
  pauseButton($('browserPause'), $('browserDemo'), labels);
  const atHelper = () => windows && !connected;
  playDemo($('windowsDemo'), { steps: () => WINDOWS_STEPS, still: DEMO.MORE, active: atHelper });
  playDemo($('browserDemo'), { steps: () => (pinned ? START_STEPS : [...PIN_STEPS, ...START_STEPS]), still: DEMO.POPUP, active: () => !atHelper() });
}

const puzzle = puzzleIcon(navigator.userAgentData?.brands);
for (const path of document.querySelectorAll('.puzzle-path')) path.setAttribute('d', puzzle);
await showSetup();
document.addEventListener('visibilitychange', refresh);
setInterval(refresh, CHECK_EVERY_MS);
startDemos();
await refresh();
