import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAQ, FEEDBACK_FORM, INDEXNOW_KEY, LANGUAGES, LLM_POST, UNINSTALL_REASONS, blogConfig, blogLanguages, blogUrl, build, lastModified, loadBlogStrings, loadPosts, loadStrings, postUrl, render, renderUninstalled, siteUrls } from '../site/build.mjs';
import { uninstallUrl } from '../src/site.js';
import { submission } from '../site/indexnow.mjs';

const template = readFileSync(new URL('../site/template.html', import.meta.url), 'utf8');
const strings = loadStrings();
const SITE = 'https://rawmind.github.io/titl/';

const tags = (text) => [...text.matchAll(/<\/?(\w+)|\{\w+\}/g)].map((m) => m[0]).sort().join(' ');

test('website has the extension\'s 15 languages with the same strings', () => {
  assert.equal(LANGUAGES.length, 15);
  assert.deepEqual(Object.keys(strings).sort(), LANGUAGES.map((l) => l.slug).sort());
  for (const lang of LANGUAGES) {
    const table = strings[lang.slug];
    assert.deepEqual(Object.keys(table).sort(), Object.keys(strings.en).sort(), lang.slug);
    for (const [key, value] of Object.entries(table)) {
      assert.ok(value.trim(), `${lang.slug}.${key} is empty`);
      assert.equal(tags(value), tags(strings.en[key]), `${lang.slug}.${key} has different markup`);
    }
  }
});

test('Arabic renders right to left', () => {
  const html = render(template, LANGUAGES.find((l) => l.slug === 'ar'), strings.ar);
  assert.match(html, /<html lang="ar" dir="rtl">/);
});

test('every page renders with no placeholder left', () => {
  for (const lang of LANGUAGES) {
    const html = render(template, lang, strings[lang.slug]);
    assert.doesNotMatch(html, /\{\{\w+\}\}|\{(store|release|guide|llmGuide|privacy|kofi|video|whisperCpp)\}/, lang.slug);
    assert.match(html, new RegExp(`<html lang="${lang.htmlLang}"`));
    assert.match(html, /hreflang="ru" href="https:\/\/rawmind\.github\.io\/titl\/ru\/"/);
  }
});

test('Russian page loads assets from the site root', () => {
  const html = render(template, LANGUAGES.find((l) => l.slug === 'ru'), strings.ru);
  assert.match(html, /href="\.\.\/style\.css"/);
  assert.match(html, /src="\.\.\/img\/screenshot-1-subtitles-1280\.webp"/);
});

test('every page links to every language and marks its own', () => {
  for (const lang of LANGUAGES) {
    const html = render(template, lang, strings[lang.slug]);
    const links = [...html.matchAll(/<li><a href="([^"]+)" hreflang="[^"]+" lang="[^"]+" data-slug="(\w+)"( aria-current="page")?>/g)];
    assert.equal(links.length, LANGUAGES.length, lang.slug);
    assert.deepEqual(links.filter((m) => m[3]).map((m) => m[2]), [lang.slug]);
    const ru = links.find((m) => m[2] === 'ru')[1];
    assert.equal(ru, lang.slug === 'en' ? 'ru/' : '../ru/', lang.slug);
  }
});

test('install tabs are wired to their panels and the redirect runs in the head', () => {
  const html = render(template, LANGUAGES[0], strings.en);
  for (const os of ['mac', 'win', 'linux']) {
    assert.match(html, new RegExp(`role="tab" id="tab-${os}" aria-controls="panel-${os}"`));
    assert.match(html, new RegExp(`role="tabpanel" id="panel-${os}" aria-labelledby="tab-${os}"`));
  }
  assert.ok(html.indexOf('location.replace') < html.indexOf('</head>'));
});

test('Google Analytics loads only after consent', () => {
  const html = render(template, LANGUAGES[0], strings.en);
  assert.doesNotMatch(html, /<script[^>]+googletagmanager/);
  assert.match(html, /const GA_ID = 'G-EDP0HX0XPS';/);
  assert.match(html, /if \(readConsent\(\) === 'yes'\) loadAnalytics\(\);/);
});

test('each OS has an install anchor that opens its tab', () => {
  for (const anchor of ['installation_macos', 'installation_windows', 'installation_linux']) assert.match(template, new RegExp(anchor));
});

test('search titles and descriptions are unique and within the length limits', () => {
  for (const key of ['title', 'metaDesc']) {
    assert.equal(new Set(LANGUAGES.map((l) => strings[l.slug][key])).size, LANGUAGES.length, key);
  }
  for (const { slug } of LANGUAGES) {
    assert.ok([...strings[slug].title].length <= 65, `${slug} title`);
    assert.ok([...strings[slug].metaDesc].length <= 160, `${slug} description`);
    assert.match(strings[slug].title, /YouTube/);
    assert.match(strings[slug].title, / · Titl$/);
  }
});

test('every page lists the same language alternates, including itself', () => {
  const expected = [...LANGUAGES.map((l) => `${l.slug} ${l.slug === 'en' ? '' : `${l.slug}/`}`), 'x-default '];
  for (const lang of LANGUAGES) {
    const html = render(template, lang, strings[lang.slug]);
    const found = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="https:\/\/rawmind\.github\.io\/titl\/([^"]*)">/g)];
    assert.deepEqual(found.map((m) => `${m[1]} ${m[2]}`), expected, lang.slug);
  }
});

test('structured data is valid JSON, describes the page and claims no rating', () => {
  for (const lang of LANGUAGES) {
    const html = render(template, lang, strings[lang.slug]);
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
    assert.equal(data['@type'], 'SoftwareApplication');
    assert.equal(data.description, strings[lang.slug].metaDesc);
    assert.equal(data.inLanguage, lang.htmlLang);
    assert.equal(data.offers.price, 0);
    assert.equal('aggregateRating' in data, false);
    assert.ok(html.includes(`<link rel="canonical" href="${data.url}">`), lang.slug);
  }
});

test('every page has FAQ structured data matching its visible questions', () => {
  for (const lang of LANGUAGES) {
    const html = render(template, lang, strings[lang.slug]);
    const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const faq = blocks.find((b) => b['@type'] === 'FAQPage');
    assert.ok(faq, lang.slug);
    assert.equal(faq.inLanguage, lang.htmlLang);
    const summaries = [...html.matchAll(/<details><summary>(.*?)<\/summary>/g)].map((m) => m[1]);
    assert.equal(summaries.length, FAQ.length, lang.slug);
    assert.deepEqual(faq.mainEntity.map((q) => q.name), summaries, lang.slug);
    for (const q of faq.mainEntity) {
      assert.equal(q.acceptedAnswer['@type'], 'Answer');
      assert.ok(q.acceptedAnswer.text.length > 20, `${lang.slug}: ${q.name}`);
      assert.doesNotMatch(q.acceptedAnswer.text, /<|\{\w+\}/, `${lang.slug}: ${q.name}`);
    }
  }
});

test('llms.txt describes Titl and links every language page', () => {
  const out = mkdtempSync(join(tmpdir(), 'titl-llms-'));
  try {
    build(out);
    const text = readFileSync(join(out, 'llms.txt'), 'utf8');
    assert.match(text, /^# Titl\n\n> /);
    assert.doesNotMatch(text, /\{\{\w+\}\}/);
    assert.match(text, new RegExp(`Interface in ${LANGUAGES.length} languages`));
    for (const lang of LANGUAGES) assert.ok(text.includes(lang.slug === 'en' ? `: ${SITE}\n` : `: ${SITE}${lang.slug}/`), lang.slug);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('every site file a page refers to is in the built site', () => {
  const out = mkdtempSync(join(tmpdir(), 'titl-site-'));
  try {
    build(out);
    for (const lang of LANGUAGES) {
      const dir = lang.slug === 'en' ? out : join(out, lang.slug);
      const html = readFileSync(join(dir, 'index.html'), 'utf8');
      const elements = html.match(/<(?:img src|a class="zoom"|link rel="(?:icon|stylesheet)")[^>]*>/g);
      const files = elements.flatMap((tag) => [
        ...[...tag.matchAll(/ (?:src|href)="([^"]+)"/g)].map((m) => m[1]),
        ...[...tag.matchAll(/ srcset="([^"]+)"/g)].flatMap((m) => m[1].split(',').map((c) => c.trim().split(' ')[0])),
      ]);
      assert.ok(files.length > 10, lang.slug);
      for (const f of files) assert.ok(existsSync(join(dir, f)), `${lang.slug}: ${f}`);
      const data = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1]);
      const ogImage = html.match(/<meta property="og:image" content="([^"]+)">/)[1];
      for (const url of [ogImage, data.image, data.screenshot]) {
        assert.ok(url.startsWith(SITE), `${lang.slug}: ${url}`);
        assert.ok(existsSync(join(out, url.slice(SITE.length))), `${lang.slug}: ${url}`);
      }
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('WebP screenshots match the store screenshots they were made from', () => {
  const sources = JSON.parse(readFileSync(new URL('./screenshots.json', import.meta.url), 'utf8'));
  for (const [name, hash] of Object.entries(sources)) {
    const png = readFileSync(new URL(`../store/${name}`, import.meta.url));
    const help = `${name} changed: run scripts/screenshots.sh`;
    assert.equal(createHash('sha256').update(png).digest('hex'), hash, help);
    for (const width of [640, 1280]) {
      assert.ok(existsSync(new URL(`../site/img/${name.replace('.png', `-${width}.webp`)}`, import.meta.url)), help);
    }
  }
});

test('every screenshot opens its full-size image', () => {
  for (const lang of LANGUAGES) {
    const html = render(template, lang, strings[lang.slug]);
    const links = [...html.matchAll(/<a class="zoom" href="([^"]+)"><img src="([^"]+)"[^>]* alt="[^"]+"><\/a>/g)];
    assert.equal(links.length, 5, lang.slug);
    for (const [, href, src] of links) assert.equal(href, src, lang.slug);
    assert.equal(html.match(/<img src="[^"]*screenshot-/g).length, links.length, lang.slug);
    assert.ok(html.includes(`<button type="button" aria-label="${strings[lang.slug].close}">`), lang.slug);
  }
});

test('IndexNow key file is served and every language page is submitted', () => {
  const out = mkdtempSync(join(tmpdir(), 'titl-indexnow-'));
  try {
    build(out);
    assert.match(INDEXNOW_KEY, /^[0-9a-f]{32}$/);
    assert.equal(readFileSync(join(out, `${INDEXNOW_KEY}.txt`), 'utf8'), INDEXNOW_KEY);
    const body = submission();
    assert.equal(body.host, 'rawmind.github.io');
    assert.equal(body.keyLocation, `${SITE}${INDEXNOW_KEY}.txt`);
    const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
    assert.deepEqual(body.urlList, [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
    for (const url of body.urlList) assert.ok(url.startsWith(SITE), url);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('lastmod is the commit day in UTC, whatever the local time zone', () => {
  const committed = execFileSync('git', ['log', '-1', '--format=%cI', '--', 'manifest.json'], { encoding: 'utf8', env: { ...process.env, TZ: 'Pacific/Kiritimati' } }).trim();
  const before = process.env.TZ;
  process.env.TZ = 'Pacific/Kiritimati';
  try {
    assert.equal(lastModified(['manifest.json']), new Date(committed).toISOString().slice(0, 10));
  } finally {
    if (before === undefined) delete process.env.TZ;
    else process.env.TZ = before;
  }
});

test('sitemap gives every page a lastmod date', () => {
  const out = mkdtempSync(join(tmpdir(), 'titl-sitemap-'));
  try {
    build(out);
    const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
    const entries = [...sitemap.matchAll(/<url><loc>([^<]+)<\/loc><lastmod>(\d{4}-\d{2}-\d{2})<\/lastmod><\/url>/g)];
    assert.equal(entries.length, siteUrls().length);
    assert.ok(entries.length > LANGUAGES.length);
    for (const [, , date] of entries) assert.ok(!Number.isNaN(Date.parse(date)) && date <= new Date().toISOString().slice(0, 10), date);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the page the extension opens on uninstall is built in every language, kept out of search and loads no analytics', () => {
  const out = mkdtempSync(join(tmpdir(), 'titl-uninstalled-'));
  try {
    build(out);
    for (const lang of LANGUAGES) {
      const dir = join(out, uninstallUrl(SITE, lang.slug, { version: '1.2.3', os: 'win' }).split('#')[0].slice(SITE.length));
      const html = readFileSync(join(dir, 'index.html'), 'utf8');
      assert.match(html, new RegExp(`<html lang="${lang.htmlLang}" dir="${lang.rtl ? 'rtl' : 'ltr'}">`));
      assert.match(html, /<meta name="robots" content="noindex">/);
      assert.doesNotMatch(html, /\{\{\w+\}\}|gtag|googletagmanager/, lang.slug);
      for (const [, file] of html.matchAll(/(?:src|href)="(\.\.[^"]*)"/g)) assert.ok(existsSync(join(dir, file)), `${lang.slug}: ${file}`);
    }
    assert.doesNotMatch(readFileSync(join(out, 'sitemap.xml'), 'utf8'), /uninstalled/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('uninstall answers use the same values in every language', () => {
  const page = readFileSync(new URL('../site/uninstalled.html', import.meta.url), 'utf8');
  const form = { action: 'https://example.test/formResponse', reason: 'entry.1', details: 'entry.2', version: 'entry.3', os: 'entry.4', lang: 'entry.5' };
  for (const lang of LANGUAGES) {
    const html = renderUninstalled(page, lang, strings[lang.slug], form);
    const radios = [...html.matchAll(/<input type="radio" name="([^"]+)" value="([^"]+)" required( data-asks-what-happened)?> <span>([^<]+)</g)];
    assert.deepEqual(radios.map((m) => [m[1], m[2], m[4]]), UNINSTALL_REASONS.map(({ value, key }) => [form.reason, value, strings[lang.slug][key]]));
    assert.match(html, /<form id="feedback" method="post" action="https:\/\/example\.test\/formResponse">/);
    assert.match(html, /<textarea name="entry\.2"/);
    assert.deepEqual(radios.filter((m) => m[3]).map((m) => m[2]), ['not-working', 'other']);
    assert.ok(html.includes(`data-what-happened="${strings[lang.slug].unDetailsOther}"`), lang.slug);
    const hidden = [...html.matchAll(/<input type="hidden" name="([^"]+)" data-param="(\w+)"/g)].map((m) => [m[2], m[1]]);
    assert.deepEqual(Object.fromEntries(hidden), { version: form.version, os: form.os, lang: form.lang });
    assert.match(html, new RegExp(`data-param="lang" value="${lang.slug}"`));
  }
});

test('uninstall answers go to a Google Form', () => {
  assert.match(FEEDBACK_FORM.action, /^https:\/\/docs\.google\.com\/forms\/d\/e\/[\w-]+\/formResponse$/);
  const { action: _action, ...fields } = FEEDBACK_FORM;
  for (const entry of Object.values(fields)) assert.match(entry, /^entry\.\d+$/);
  assert.equal(new Set(Object.values(fields)).size, 5);
});

const posts = loadPosts();
const blogStrings = loadBlogStrings();

test('every post has a date, title, search title and description within limits, in languages the site has', () => {
  assert.ok(posts.length > 0);
  for (const post of posts) {
    const id = `${post.lang}/${post.slug}`;
    assert.ok(LANGUAGES.some((l) => l.slug === post.lang), id);
    assert.ok(post.lang in blogStrings, `${post.lang} needs blog strings`);
    assert.ok(!Number.isNaN(Date.parse(post.date)), id);
    assert.ok(post.title, id);
    assert.ok([...`${post.seo_title} · Titl`].length <= 65, `${id} search title`);
    assert.ok([...post.description].length <= 160, `${id} description`);
    assert.ok(posts.some((p) => p.lang === 'en' && p.slug === post.slug), `${id} needs an English version`);
  }
});

test('blog strings have the same keys in every language', () => {
  for (const [slug, table] of Object.entries(blogStrings)) {
    assert.deepEqual(Object.keys(table).sort(), Object.keys(blogStrings.en).sort(), slug);
  }
});

test('blog config gives Jekyll every blog language with resolved site strings', () => {
  const config = blogConfig(strings, posts);
  assert.equal(config.url + config.baseurl + '/', SITE);
  assert.deepEqual(config.blog_languages, blogLanguages(posts).map((l) => l.slug));
  for (const slug of config.blog_languages) {
    assert.equal(config.url + config.languages[slug].home, slug === 'en' ? SITE : `${SITE}${slug}/`);
    for (const value of Object.values(config.site_strings[slug])) assert.doesNotMatch(value, /\{\w+\}/, slug);
  }
});

test('the sitemap lists every blog index and post', () => {
  const urls = new Set(siteUrls(posts).map(({ url }) => url));
  for (const lang of blogLanguages(posts)) assert.ok(urls.has(blogUrl(lang.slug)), lang.slug);
  for (const post of posts) assert.ok(urls.has(postUrl(post.lang, post.slug)), `${post.lang}/${post.slug}`);
});

test('home pages link the local LLM post in their language, or the README without one', () => {
  for (const lang of LANGUAGES) {
    const html = render(template, lang, strings[lang.slug]);
    const own = posts.some((p) => p.lang === lang.slug && p.slug === LLM_POST);
    const expected = own ? postUrl(lang.slug, LLM_POST) : 'https://github.com/rawmind/titl#local-llm';
    assert.ok(html.includes(`href="${expected}"`), lang.slug);
    assert.equal(html.includes('href="blog/"'), blogLanguages(posts).includes(lang), lang.slug);
  }
});
