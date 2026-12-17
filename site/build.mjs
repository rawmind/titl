import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
export const BLOG_DIR = 'blog';
export const LLM_POST = 'local-llm-translation';
const POST_FILE = /^(\d{4}-\d{2}-\d{2})-([a-z0-9-]+)\.md$/;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

export function loadStrings() {
  return Object.fromEntries(
    readdirSync(join(here, 'i18n'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => [f.replace('.json', ''), JSON.parse(readFileSync(join(here, 'i18n', f), 'utf8'))]),
  );
}

const frontMatter = (source) =>
  Object.fromEntries(
    (source.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '').split('\n').map((line) => {
      const i = line.indexOf(':');
      const value = line.slice(i + 1).trim();
      return [line.slice(0, i).trim(), value.startsWith('"') ? JSON.parse(value) : value];
    }),
  );

export function loadPosts() {
  return LANGUAGES.flatMap((lang) => {
    const dir = join(here, BLOG_DIR, lang.slug, '_posts');
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .map((file) => [file, file.match(POST_FILE)])
      .filter(([, match]) => match)
      .map(([file, [, date, slug]]) => ({ lang: lang.slug, slug, date, file: `site/${BLOG_DIR}/${lang.slug}/_posts/${file}`, ...frontMatter(readFileSync(join(dir, file), 'utf8')) }));
  });
}

export const loadBlogStrings = () => JSON.parse(readFileSync(join(here, BLOG_DIR, '_data', 'strings.json'), 'utf8'));

export const urlFor = (slug) => (slug === 'en' ? SITE : `${SITE}${slug}/`);
export const blogUrl = (slug) => `${urlFor(slug)}${BLOG_DIR}/`;
export const postUrl = (slug, post) => `${blogUrl(slug)}${post}/`;
export const blogLanguages = (posts) => LANGUAGES.filter((l) => posts.some((p) => p.lang === l.slug));

const linksFor = (slug, posts) => ({
  ...LINKS,
  llmGuide: posts.some((p) => p.lang === slug && p.slug === LLM_POST) ? postUrl(slug, LLM_POST) : LINKS.llmGuide,
});
const withLinks = (text, links = LINKS) => text.replace(/\{(\w+)\}/g, (m, key) => links[key] ?? m);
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

const faqLd = (lang, strings, links) =>
  JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    inLanguage: lang.htmlLang,
    mainEntity: FAQ.map((n) => ({
      '@type': 'Question',
      name: plainText(strings[`q${n}`]),
      acceptedAnswer: { '@type': 'Answer', text: plainText(withLinks(strings[`a${n}`], links)) },
    })),
  }).replace(/</g, '\\u003c');

export function render(template, lang, strings, posts = loadPosts(), blogStrings = loadBlogStrings()) {
  const links = linksFor(lang.slug, posts);
  const hasBlog = blogLanguages(posts).includes(lang);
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
    ...links,
    ...Object.fromEntries(Object.entries(strings).map(([k, v]) => [k, withLinks(v, links)])),
    htmlLang: lang.htmlLang,
    dir: lang.rtl ? 'rtl' : 'ltr',
    ogLocale: lang.ogLocale,
    slug: lang.slug,
    url: urlFor(lang.slug),
    blogNav: hasBlog ? `<a href="${BLOG_DIR}/">${blogStrings[lang.slug].navBlog}</a>` : '',
    site: SITE,
    gaId: GA_ID,
    base,
    alternates,
    jsonLd: jsonLd(lang, strings),
    faqLd: faqLd(lang, strings, links),
    faqItems: FAQ.map((n) => `      <details><summary>${withLinks(strings[`q${n}`], links)}</summary><p>${withLinks(strings[`a${n}`], links)}</p></details>`).join('\n'),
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

const BLOG_FILES = [`site/${BLOG_DIR}/_layouts`, `site/${BLOG_DIR}/_includes`, `site/${BLOG_DIR}/_data`, `site/${BLOG_DIR}/_plugins`, `site/${BLOG_DIR}/assets`, `site/${BLOG_DIR}/_config.yml`, 'site/style.css'];

export function siteUrls(posts = loadPosts()) {
  return [
    ...LANGUAGES.map((l) => ({ url: urlFor(l.slug), lastmod: lastModified(['site/template.html', 'site/build.mjs', 'site/style.css', `site/i18n/${l.slug}.json`]) })),
    ...blogLanguages(posts).map((l) => ({
      url: blogUrl(l.slug),
      lastmod: lastModified([...BLOG_FILES, `site/${BLOG_DIR}/${l.slug}/_posts`]),
    })),
    ...posts.map((p) => ({ url: postUrl(p.lang, p.slug), lastmod: lastModified([...BLOG_FILES, p.file]) })),
  ];
}

const BLOG_SITE_STRINGS = ['navInstall', 'ctaAdd', 'ctaHelper', 'changelogLabel', 'privacyLabel', 'support', 'cookieSettings', 'footerFree', 'consentText', 'consentAccept', 'consentDecline', 'language'];

export function blogConfig(strings = loadStrings(), posts = loadPosts()) {
  const site = new URL(SITE);
  const languages = blogLanguages(posts);
  return {
    url: site.origin,
    baseurl: site.pathname.replace(/\/$/, ''),
    ga_id: GA_ID,
    links: LINKS,
    blog_languages: languages.map((l) => l.slug),
    languages: Object.fromEntries(
      languages.map((l) => [l.slug, { htmlLang: l.htmlLang, ogLocale: l.ogLocale, name: l.name, dir: l.rtl ? 'rtl' : 'ltr', home: new URL(urlFor(l.slug)).pathname }]),
    ),
    site_strings: Object.fromEntries(
      languages.map((l) => [l.slug, Object.fromEntries(BLOG_SITE_STRINGS.map((key) => [key, withLinks(strings[l.slug][key], linksFor(l.slug, posts))]))]),
    ),
  };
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

export function renderLlms(text, posts = loadPosts()) {
  const values = {
    posts: posts.map((p) => `- ${p.title} (${LANGUAGES.find((l) => l.slug === p.lang).htmlLang}, ${p.date}): ${postUrl(p.lang, p.slug)}`).join('\n'),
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

export function lastModified(paths) {
  try {
    const date = execFileSync('git', ['log', '-1', '--date=format-local:%Y-%m-%d', '--format=%cd', '--', ...paths], { cwd: root, encoding: 'utf8', env: { ...process.env, TZ: 'UTC' } }).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  } catch {}
  return new Date().toISOString().slice(0, 10);
}

export function build(out = join(root, 'dist', 'site')) {
  const template = readFileSync(join(here, 'template.html'), 'utf8');
  const uninstalled = readFileSync(join(here, 'uninstalled.html'), 'utf8');
  const strings = loadStrings();
  const posts = loadPosts();
  const blogStrings = loadBlogStrings();
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, 'store'), { recursive: true });
  mkdirSync(join(out, 'icons'), { recursive: true });
  for (const lang of LANGUAGES) {
    const dir = lang.slug === 'en' ? out : join(out, lang.slug);
    mkdirSync(join(dir, UNINSTALL_DIR), { recursive: true });
    writeFileSync(join(dir, 'index.html'), render(template, lang, strings[lang.slug], posts, blogStrings));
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
  const sitemap = siteUrls(posts).map(({ url, lastmod }) => `  <url><loc>${url}</loc><lastmod>${lastmod}</lastmod></url>`).join('\n');
  writeFileSync(join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemap}\n</urlset>\n`);
  writeFileSync(join(out, 'llms.txt'), renderLlms(readFileSync(join(here, 'llms.txt'), 'utf8'), posts));
  writeFileSync(join(out, `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY);
  writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n`);
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = build();
  writeFileSync(join(root, 'dist', 'blog.yml'), JSON.stringify(blogConfig(), null, 2));
  console.log(`Built ${out}`);
}
