export const RATING_KEY = 'rating';
export const RATING_AFTER_SESSIONS = 3;
export const RATING_MIN_SESSION_MS = 2 * 60 * 1000;
export const RATING_DONE = 'done';
export const ISSUES_URL = 'https://github.com/rawmind/titl/issues/new';
export const ISSUE_TEMPLATE = 'bug_report.yml';
export const STORE_ID = 'bpapgchpopccpbgbkfldmdmfmddgoeme';

export function countSession(rating, durationMs) {
  const current = rating ?? { sessions: 0 };
  if (current.status === RATING_DONE || !(durationMs >= RATING_MIN_SESSION_MS)) return current;
  return { ...current, sessions: (current.sessions ?? 0) + 1 };
}

export function shouldAsk(rating) {
  return rating?.status !== RATING_DONE && (rating?.sessions ?? 0) >= RATING_AFTER_SESSIONS;
}

export function finish(rating) {
  return { ...(rating ?? { sessions: 0 }), status: RATING_DONE };
}

export function reviewsUrl() {
  return `https://chromewebstore.google.com/detail/${STORE_ID}/reviews`;
}

const BROWSERS = [
  ['Microsoft Edge', 'Edge'],
  ['Brave', 'Brave'],
  ['Google Chrome', 'Chrome'],
  ['Chromium', 'Chromium'],
];

const SYSTEMS = { mac: 'macOS', win: 'Windows', linux: 'Linux', cros: 'ChromeOS' };

export function browserName(brands = [], isBrave = false) {
  if (isBrave) return 'Brave';
  const names = brands.map((b) => b.brand);
  const match = BROWSERS.find(([brand]) => names.includes(brand));
  const version = brands.find((b) => b.brand === match?.[0])?.version;
  return match ? `${match[1]}${version ? ` ${version}` : ''}` : 'Other';
}

export function systemName({ os, arch } = {}) {
  return `${SYSTEMS[os] ?? 'Other'}${arch ? ` ${arch}` : ''}`;
}

export function feedbackUrl(version, browser, system) {
  const details = [`Titl extension ${version}`, browser, system].filter(Boolean).join(' · ');
  const params = new URLSearchParams({ template: ISSUE_TEMPLATE, extra: details });
  return `${ISSUES_URL}?${params}`;
}
