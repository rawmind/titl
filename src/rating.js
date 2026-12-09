export const RATING_KEY = 'rating';
export const RATING_AFTER_SESSIONS = 3;
export const RATING_MIN_SESSION_MS = 2 * 60 * 1000;
export const RATING_DONE = 'done';
export const ISSUES_URL = 'https://github.com/rawmind/titl/issues/new';
export const ISSUE_TEMPLATE = 'in_app_issue.yml';
export const REPORT_HASH = 'report';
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

export const MAX_REPORT_URL = 8000;

export function debugBlock(debug) {
  return `<details>\n<summary>Debug info</summary>\n\n\`\`\`text\n${debug}\n\`\`\`\n\n</details>\n`;
}

export function feedbackUrl(version, browser, system, debug) {
  const details = [`Titl extension ${version}`, browser, system].filter(Boolean).join(' · ');
  const params = new URLSearchParams({ template: ISSUE_TEMPLATE, extra: details });
  if (debug) params.set('debug', debugBlock(debug));
  return `${ISSUES_URL}?${params}`;
}
