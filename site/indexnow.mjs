import { INDEXNOW_KEY, LANGUAGES, SITE, urlFor } from './build.mjs';

export const ENDPOINT = 'https://api.indexnow.org/indexnow';

export const submission = () => ({
  host: new URL(SITE).host,
  key: INDEXNOW_KEY,
  keyLocation: `${SITE}${INDEXNOW_KEY}.txt`,
  urlList: LANGUAGES.map((l) => urlFor(l.slug)),
});

export async function submit() {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(submission()),
  });
  console.log(`IndexNow ${response.status} for ${submission().urlList.length} URLs`);
  if (!response.ok) throw new Error(await response.text());
}

if (process.argv[1] === new URL(import.meta.url).pathname) await submit();
