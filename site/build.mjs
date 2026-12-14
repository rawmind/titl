import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAGNOSTIC_PARAMS } from '../src/diagnostic-params.js';

export const SITE = 'https://rawmind.github.io/titl/';
const REPO = 'https://github.com/rawmind/titl';
const GA_ID = 'G-EDP0HX0XPS';
export const INDEXNOW_KEY = '2268e53049fc43d984f4e8365ac3ba5b';

export const LANGUAGES = [
  { slug: 'en', htmlLang: 'en', ogLocale: 'en_US', name: 'English', match: ['en'] },
  { slug: 'zh', htmlLang: 'zh-CN', ogLocale: 'zh_CN', name: '中文', match: ['zh'] },
  { slug: 'ja', htmlLang: 'ja', ogLocale: 'ja_JP', name: '日本語', match: ['ja'] },
  { slug: 'hi', htmlLang: 'hi', ogLocale: 'hi_IN', name: 'हिन्दी', match: ['hi'] },
  { slug: 'es', htmlLang: 'es', ogLocale: 'es_ES', name: 'Español', match: ['es'] },
  { slug: 'ar', htmlLang: 'ar', ogLocale: 'ar_AR', name: 'العربية', match: ['ar'], rtl: true },
  { slug: 'fr', htmlLang: 'fr', ogLocale: 'fr_FR', name: 'Français', match: ['fr'] },
  { slug: 'bn', htmlLang: 'bn', ogLocale: 'bn_BD', name: 'বাংলা', match: ['bn'] },
  { slug: 'pt', htmlLang: 'pt-BR', ogLocale: 'pt_BR', name: 'Português', match: ['pt'] },
  { slug: 'ru', htmlLang: 'ru', ogLocale: 'ru_RU', name: 'Русский', match: ['ru', 'be', 'kk'] },
  { slug: 'id', htmlLang: 'id', ogLocale: 'id_ID', name: 'Bahasa Indonesia', match: ['id', 'in', 'ms'] },
  { slug: 'tr', htmlLang: 'tr', ogLocale: 'tr_TR', name: 'Türkçe', match: ['tr'] },
  { slug: 'vi', htmlLang: 'vi', ogLocale: 'vi_VN', name: 'Tiếng Việt', match: ['vi'] },
  { slug: 'uk', htmlLang: 'uk', ogLocale: 'uk_UA', name: 'Українська', match: ['uk'] },
  { slug: 'sr', htmlLang: 'sr-Latn', ogLocale: 'sr_RS', name: 'Srpski', match: ['sr', 'hr', 'bs', 'sh', 'cnr'] },
];

const LINKS = {
  store: 'https://chromewebstore.google.com/detail/titl/bpapgchpopccpbgbkfldmdmfmddgoeme',
  storeReviews: 'https://chromewebstore.google.com/detail/titl/bpapgchpopccpbgbkfldmdmfmddgoeme/reviews',
  github: REPO,
  release: `${REPO}/releases/latest`,
  winExe: `${REPO}/releases/latest/download/titl-windows-x64.exe`,
  guide: `${REPO}#install`,
  llmGuide: `${REPO}#local-llm`,
  changelog: `${REPO}/blob/master/CHANGELOG.md`,
  privacy: `${REPO}/blob/master/PRIVACY.md`,
  security: `${REPO}/blob/master/SECURITY.md`,
  signing: `${REPO}#code-signing-policy`,
  kofi: 'https://ko-fi.com/rwmnd',
  video: 'https://www.youtube.com/watch?v=uu_h3BTFQjA',
  whisperCpp: 'https://github.com/ggml-org/whisper.cpp',
};

export const FAQ = ['8', '10', '1', '2', '3', '6', '7', '9', '11', '12', '4', '5'];

export const FEEDBACK_FORM = {
  action: 'https://docs.google.com/forms/d/e/1FAIpQLSdIwzBEIKA2WmiGV8Ci5HevvXjoxFzYMAUyICPgQSbxFgGWaQ/formResponse',
  reason: 'entry.1564052758',
  details: 'entry.457499398',
  version: 'entry.1556659413',
  os: 'entry.2040123599',
  lang: 'entry.516663257',
};

export const UNINSTALL_REASONS = [
  { value: 'separate-program', key: 'unHelper' },
  { value: 'not-working', key: 'unSetup', asksWhatHappened: true },
  { value: 'quality', key: 'unQuality' },
  { value: 'slow', key: 'unSlow' },
  { value: 'not-needed', key: 'unDone' },
  { value: 'other', key: 'unOther', asksWhatHappened: true },
];

export const UNINSTALL_DIR = 'uninstalled';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

export function loadStrings() {
  return Object.fromEntries(
    readdirSync(join(here, 'i18n'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => [f.replace('.json', ''), JSON.parse(readFileSync(join(here, 'i18n', f), 'utf8'))]),
  );
}

export const urlFor = (slug) => (slug === 'en' ? SITE : `${SITE}${slug}/`);
const withLinks = (text) => text.replace(/\{(\w+)\}/g, (m, key) => LINKS[key] ?? m);
const escapeAttr = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const jsonLd = (lang, strings) =>
  JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Titl',
    description: strings.metaDesc,
    url: urlFor(lang.slug),
    inLanguage: lang.htmlLang,
    applicationCategory: 'BrowserApplication',
    operatingSystem: 'macOS, Windows, Linux',
    image: `${SITE}icons/icon128.png`,
    screenshot: `${SITE}store/screenshot-1-subtitles.png`,
    installUrl: LINKS.store,
    license: `${REPO}/blob/master/LICENSE`,
    isAccessibleForFree: true,
    sameAs: [LINKS.github, LINKS.store],
    offers: { '@type': 'Offer', price: 0, priceCurrency: 'USD' },
  }).replace(/</g, '\\u003c');

function plainText(html) {
  let text = html;
  let previous;
  do {
    previous = text;
    text = text.replace(/<[^>]*>/g, '');
  } while (text !== previous);
  return text.replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

const faqLd = (lang, strings) =>
  JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: lang.htmlLang,
    mainEntity: FAQ.map((n) => ({
      '@type': 'Question',
      name: plainText(strings[`q${n}`]),
      acceptedAnswer: { '@type': 'Answer', text: plainText(withLinks(strings[`a${n}`])) },
    })),
  }).replace(/</g, '\\u003c');

export function render(template, lang, strings) {
  const base = lang.slug === 'en' ? '' : '../';
  const alternates = [
    ...LANGUAGES.map((l) => `  <link rel="alternate" hreflang="${l.slug}" href="${urlFor(l.slug)}">`),
    `  <link rel="alternate" hreflang="x-default" href="${SITE}">`,
  ].join('\n');
  const languageLinks = LANGUAGES.map((l) => {
    const href = `${base}${l.slug === 'en' ? '' : `${l.slug}/`}`;
    const current = l.slug === lang.slug ? ' aria-current="page"' : '';
    return `          <li><a href="${href || './'}" hreflang="${l.htmlLang}" lang="${l.htmlLang}" data-slug="${l.slug}"${current}>${l.name}</a></li>`;
  }).join('\n');
  const values = {
    ...LINKS,
    ...Object.fromEntries(Object.entries(strings).map(([k, v]) => [k, withLinks(v)])),
    htmlLang: lang.htmlLang,
    dir: lang.rtl ? 'rtl' : 'ltr',
    ogLocale: lang.ogLocale,
    slug: lang.slug,
    url: urlFor(lang.slug),
    site: SITE,
    gaId: GA_ID,
    base,
    alternates,
    jsonLd: jsonLd(lang, strings),
    faqLd: faqLd(lang, strings),
    faqItems: FAQ.map((n) => `      <details><summary>${withLinks(strings[`q${n}`])}</summary><p>${withLinks(strings[`a${n}`])}</p></details>`).join('\n'),
    languageLinks,
    languageName: lang.name,
    langsJson: JSON.stringify(LANGUAGES.map(({ slug, match }) => ({ slug, match }))),
  };
  for (const key of ['title', 'metaDesc', 'shotAlt', 'scrYoutubeAlt', 'scrPopupAlt', 'scrOptionsAlt', 'scrLlmAlt', 'close', 'language', 's2Title']) {
    values[key] = escapeAttr(strings[key]);
  }
  return template.replace(/\{\{(\w+)\}\}/g, (m, key) => {
    if (!(key in values)) throw new Error(`${lang.slug}: missing ${key}`);
    return values[key];
  });
}

export function renderUninstalled(template, lang, strings, form = FEEDBACK_FORM) {
  const values = {
    ...strings,
    htmlLang: lang.htmlLang,
    dir: lang.rtl ? 'rtl' : 'ltr',
    base: lang.slug === 'en' ? '../' : '../../',
    home: '../',
    unDetailsWhatHappened: escapeAttr(strings.unDetailsOther),
    formAction: escapeAttr(form.action),
    formDetails: escapeAttr(form.details),
    formVersion: escapeAttr(form.version),
    formOs: escapeAttr(form.os),
    diagnosticParams: DIAGNOSTIC_PARAMS.join(' '),
    formLang: escapeAttr(form.lang),
    slug: lang.slug,
    reasons: UNINSTALL_REASONS.map(
      ({ value, key, asksWhatHappened }) => `        <label class="reason"><input type="radio" name="${escapeAttr(form.reason)}" value="${value}" required${asksWhatHappened ? ' data-asks-what-happened' : ''}> <span>${strings[key]}</span></label>`,
    ).join('\n'),
  };
  return template.replace(/\{\{(\w+)\}\}/g, (m, key) => {
    if (!(key in values)) throw new Error(`${lang.slug}: missing ${key}`);
    return values[key];
  });
}

export function renderLlms(text) {
  const values = {
    ...LINKS,
    site: SITE,
    languageCount: String(LANGUAGES.length),
    languages: LANGUAGES.map((l) => `- ${l.name} (${l.htmlLang}): ${urlFor(l.slug)}`).join('\n'),
  };
  return text.replace(/\{\{(\w+)\}\}/g, (m, key) => {
    if (!(key in values)) throw new Error(`llms.txt: missing ${key}`);
    return values[key];
  });
}

export function lastModified(slug) {
  const paths = ['site/template.html', 'site/build.mjs', 'site/style.css', `site/i18n/${slug}.json`];
  try {
    const date = execFileSync('git', ['log', '-1', '--format=%cs', '--', ...paths], { cwd: root, encoding: 'utf8' }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  } catch {}
  return new Date().toISOString().slice(0, 10);
}

export function build(out = join(root, 'dist', 'site')) {
  const template = readFileSync(join(here, 'template.html'), 'utf8');
  const uninstalled = readFileSync(join(here, 'uninstalled.html'), 'utf8');
  const strings = loadStrings();
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'store'), { recursive: true });
  mkdirSync(join(out, 'icons'), { recursive: true });
  for (const lang of LANGUAGES) {
    const dir = lang.slug === 'en' ? out : join(out, lang.slug);
    mkdirSync(join(dir, UNINSTALL_DIR), { recursive: true });
    writeFileSync(join(dir, 'index.html'), render(template, lang, strings[lang.slug]));
    writeFileSync(join(dir, UNINSTALL_DIR, 'index.html'), renderUninstalled(uninstalled, lang, strings[lang.slug]));
  }
  cpSync(join(here, 'style.css'), join(out, 'style.css'));
  for (const f of readdirSync(join(root, 'store')).filter((name) => name.endsWith('.png'))) {
    cpSync(join(root, 'store', f), join(out, 'store', f));
  }
  cpSync(join(here, 'img'), join(out, 'img'), { recursive: true });
  for (const f of readdirSync(join(root, 'icons')).filter((name) => name.endsWith('.png') || name === 'icon.svg')) {
    cpSync(join(root, 'icons', f), join(out, 'icons', f));
  }
  const sitemap = LANGUAGES.map((l) => `  <url><loc>${urlFor(l.slug)}</loc><lastmod>${lastModified(l.slug)}</lastmod></url>`).join('\n');
  writeFileSync(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemap}\n</urlset>\n`);
  writeFileSync(join(out, 'llms.txt'), renderLlms(readFileSync(join(here, 'llms.txt'), 'utf8')));
  writeFileSync(join(out, `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY);
  writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`Built ${build()}`);
