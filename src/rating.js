export const RATING_KEY = 'rating';
export const RATING_AFTER_SESSIONS = 3;
export const RATING_MIN_DAYS = 2;
export const RATING_MIN_SESSION_MS = 2 * 60 * 1000;
export const RATING_DONE = 'done';
export const RATING_REPORTED = 'reported';
export const RATING_RETRY_SESSIONS = 10;
export const RATING_MAX_FAILURE_SHARE = 0.5;
export const RATING_QUIET_AFTER_ERROR_MS = 10 * 60 * 1000;
export const FEEDBACK_EMAIL = 'titl@devs.team';
export const ISSUES_URL = 'https://github.com/rawmind/titl/issues/new';
export const ISSUE_TEMPLATE = 'in_app_issue.yml';
export const REPORT_HASH = 'report';
export const STORE_ID = 'bpapgchpopccpbgbkfldmdmfmddgoeme';

export function localDay(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function sessionCounts({ durationMs, error, cues, requests = 0, failures = 0 }) {
  if (error || !(durationMs >= RATING_MIN_SESSION_MS)) return false;
  if (requests > 0 && failures / requests > RATING_MAX_FAILURE_SHARE) return false;
  return cues == null || cues > 0;
}

export function recentError(errors, now = Date.now()) {
  return Array.isArray(errors) && errors.some((e) => now - e.at < RATING_QUIET_AFTER_ERROR_MS);
}

export function countSession(rating, durationMs, now = Date.now()) {
  if (rating?.status === RATING_DONE || !(durationMs >= RATING_MIN_SESSION_MS)) return rating;
  const current = rating ?? { sessions: 0 };
  const days = [...new Set([...(current.days ?? []), localDay(now)])].slice(-RATING_MIN_DAYS);
  return { ...current, sessions: (current.sessions ?? 0) + 1, days };
}

export function shouldAsk(rating) {
  if (rating?.status === RATING_DONE) return false;
  if (rating?.status === RATING_REPORTED) return (rating.sessions ?? 0) >= rating.askAt;
  return (rating?.sessions ?? 0) >= RATING_AFTER_SESSIONS && (rating?.days?.length ?? 0) >= RATING_MIN_DAYS;
}

export function finish(rating) {
  return { ...(rating ?? { sessions: 0 }), status: RATING_DONE };
}

export function reported(rating) {
  if (rating?.status === RATING_DONE) return rating;
  if (rating?.status === RATING_REPORTED) return finish(rating);
  const sessions = rating?.sessions ?? 0;
  return { ...rating, sessions, status: RATING_REPORTED, askAt: sessions + RATING_RETRY_SESSIONS };
}

export const REVIEW_CAMPAIGN = { utm_source: 'titl', utm_medium: 'rating_prompt' };

export function reviewsUrl() {
  return `https://chromewebstore.google.com/detail/${STORE_ID}/reviews?${new URLSearchParams(REVIEW_CAMPAIGN)}`;
}

export const MAX_REPORT_URL = 8000;
export const CLIPBOARD_NOTE = 'Debug info is on your clipboard: paste it into the Debug info field above.';

export function codeFence(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
}

export function debugBlock(debug) {
  const fence = codeFence(debug);
  return `<details>\n<summary>Debug info</summary>\n\n${fence}text\n${debug}\n${fence}\n\n</details>\n`;
}

export function reportFits(url) {
  return encodeURIComponent(url).length <= MAX_REPORT_URL;
}

export function feedbackUrl(version, browser, system, debug, note) {
  const params = new URLSearchParams({ template: ISSUE_TEMPLATE });
  if (debug) params.set('debug', debugBlock(debug));
  else params.set('extra', [[`Titl extension ${version}`, browser, system].filter(Boolean).join(' · '), note].filter(Boolean).join('\n\n'));
  return `${ISSUES_URL}?${params}`;
}

export function emailUrl(version) {
  return `mailto:${FEEDBACK_EMAIL}?${new URLSearchParams({ subject: `Titl ${version}: problem report` }).toString().replaceAll('+', '%20')}`;
}
