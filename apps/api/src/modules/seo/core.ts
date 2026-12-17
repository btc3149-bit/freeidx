/**
 * SEO 核心保底（§16.4，不可停用）：
 *  - robots.txt 装配引擎：核心基线 + 插件片段有序合并去重
 *  - PageMeta 构造（契约 ⑤ 上下文：路由类型 + 实体数据 + setting 源）
 *  - 爬虫预渲染分发：Cache API 前置 → R2 seo/{tid}.html → 模板串兜底（请求期 CPU≈0）
 * sitemap/JSON-LD/OG/.htm 301 归 seo 插件（extensions/seo.ts）。
 */
import { Hono } from 'hono';
import {
  SITE_DESC_MAX,
  clipText,
  forumNameOf,
  localizedSetting,
  normForumNameI18n,
  normNameI18n,
  plainText,
  siteDescriptionOf,
  siteTitleOf,
  stripSiteSuffix,
  type PageMeta,
  type RobotsContribution,
  type SiteSetting,
} from '@freeidx/shared';
import type { D1b } from '../../core/db';
import type { Cache } from '../../core/cache';
import { BOT_HTML_TTL, SHARED_UA, edgeLookup, edgeStore, isPersonalRequest, maybeCtx } from '../../core/cache/edge';
import { forumRankCompare, loadForumlist, loadGrouplist, loadSetting } from '../../core/loaders';
import { forumListAccessFilter } from '../../core/access';
import { createApiT, type ApiT } from '../../core/i18n';
import { getExtensions } from '../../core/extensions';
import { escAttr, iconLinkTags } from '../../core/fmt';
import { anonNameOf, isAnonymous } from '../../core/anon';
import type { ExtensionsRuntime } from '../../core/extensions/registry';
import { classifyUserAgent, matchPolicyCrawler, pageRoute } from '../../core/crawler';
import { canonicalBase } from '../../core/site';
import { redactPaidBlocks, stripPaidMarkers } from '../shared';
import type { Env } from '../../types/env';

type ReadEnv = { Bindings: Env; Variables: { db: D1b; cache: Cache; runlevel: number } };

/**
 * 核心 robots 基线。
 * 修复「声明与路由不一致」：原 `/serach-*` 是历史拼写、真实路由是 `/search`；`/user-*` 对不上 `/user/:id`
 * （用户页由预渲染页输出 noindex,follow 收敛）。另放行 `/api/attachments/`：正文图片全在该路径下，
 * 原来的 `Disallow: /api/` 会连带屏蔽 Googlebot-Image（长路径 Allow 优先于短路径 Disallow）。
 * 登录/发帖/个人/管理类功能页对爬虫一律 404，这里显式屏蔽以省抓取预算。
 */
export const CORE_ROBOTS_BASE = [
  'User-agent: *',
  'Disallow: /admin',
  'Disallow: /api/',
  'Allow: /api/attachments/',
  'Disallow: /search',
  'Disallow: /login',
  'Disallow: /register',
  'Disallow: /resetpw',
  'Disallow: /reset-password',
  'Disallow: /new',
  'Disallow: /me',
  'Disallow: /mod',
  'Disallow: /order',
];

/** robots.txt 边缘缓存 TTL（与响应头 max-age 一致：爬虫本就按该值缓存，边缘层只是把这句承诺落到实处） */
const ROBOTS_TTL = 3600;

/**
 * 装配引擎：order 小者在前、同 order 按贡献顺序；逐行去重。
 * 去重范围限定在当前 User-agent 分组内：不同爬虫分组各自附带的同名规则
 * （如每个 AI 组都写 `Disallow: /admin`）不能被全局去重吞掉，否则后一个组会丢规则、回落到 Allow: /。
 */
export function assembleRobots(base: string[], contribs: RobotsContribution[]): string {
  const sorted = [...contribs].sort((a, b) => a.order - b.order);
  const lines: string[] = [];
  let seen = new Set<string>();
  for (const l of [...base, ...sorted.flatMap((c) => c.lines)]) {
    if (/^user-agent\s*:/i.test(l)) seen = new Set<string>();
    if (seen.has(l)) continue;
    seen.add(l);
    lines.push(l);
  }
  return lines.join('\n') + '\n';
}

export function seoCoreRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.get('/robots.txt', async (c) => {
    // 边缘缓存前置：robots.txt 是全站同值文档、且是爬虫最高频抓取目标，命中即省掉整套扩展装配（getExtensions）。
    // 带登录轨 Cookie 的请求（站长自查）跳过读缓存，保证配置变更当场可见。
    if (!isPersonalRequest(c.req.raw.headers)) {
      const hit = await edgeLookup(c.req.url, SHARED_UA);
      if (hit) return hit;
    }
    const rt = await getExtensions(c.get('cache'), c.get('db'));
    const base = [...CORE_ROBOTS_BASE];
    // 插件贡献的 {SITE_URL} 占位在请求期替换：主域名 = 后台「站点网址」优先（多域名部署），
    // SITE_URL 兜底；两者皆空回落当前请求域。sitemap 绝对地址必须指向主域名，否则备用域会各自声明一份。
    const setting = await loadSetting(c.get('cache'), c.get('db'));
    const body = assembleRobots(base, rt.robots).replace(/\{SITE_URL\}/g, canonicalBase(c, setting));
    edgeStore(c.req.url, SHARED_UA, body, ROBOTS_TTL, maybeCtx(c), 'text/plain; charset=utf-8');
    return c.text(body, 200, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': `public, max-age=${ROBOTS_TTL}`,
    });
  });

  return app;
}

/* ---------------- OG / 图片 / 预渲染产物版本 ---------------- */

/** 默认分享图（apps/web/public/og-default.png，1200×630）：后台未配 logo、帖子无首图时的兜底 og:image */
export const DEFAULT_OG_IMAGE = '/og-default.png';

/** 生成侧 R2 静态页的格式版本标记：预渲染只认带该标记的产物，旧版 R2 对象自动回落新模板串 */
export const SEO_HTML_MARK = '<!--seo:v2-->';

/** 派生图 URL 版本号（与 apps/web/src/lib/post-html.ts 的 DERIVED_VER 保持一致） */
const DERIVED_VER = '2';

const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i;
const ATTACH_SRC_RE = /^(?:https?:\/\/[^/\s]+)?(\/api\/attachments\/\d+\/preview)(?:\?[^"'<>]*)?$/i;

/** 无信息 alt（空 / image.png / 1.jpg / IMG_0001.JPEG 这类文件名）——预渲染时改用帖子标题作 alt */
function isGenericAlt(alt: string): boolean {
  const s = alt.trim();
  if (!s) return true;
  return /^(?:image|img|photo|pic|picture|screenshot|截图|截屏|图片|图像)[\s_-]*\d*(?:\.(?:png|jpe?g|gif|webp|bmp|avif|svg))?$/i.test(s);
}

/**
 * 预渲染正文图片优化（爬虫侧）：正文里 `/api/attachments/:aid/preview` 原图改写成派生图 URL——
 *  - src 走 `?t=2`（1280px 中图，缺失回落原图）；
 *  - 补 srcset（400w 缩略图 / 1280w 中图）+ sizes，窄屏不必下载原图；
 *  - alt 缺失或是 `image.png` 这类文件名时改用 fallbackAlt（帖子标题）；
 *  - 补 loading=lazy / decoding=async（写时定稿已有则保留）。
 * 前端浏览器侧的同一变换见 apps/web/src/lib/post-html.ts；这里是给不执行 JS 的爬虫用的服务端镜像。
 */
export function enhancePrerenderImages(html: string, fallbackAlt = ''): string {
  if (!html || !html.includes('/api/attachments/')) return html;
  const alt = clipText(plainText(fallbackAlt), 80);
  return html.replace(IMG_TAG_RE, (tag) => {
    const srcMatch = SRC_ATTR_RE.exec(tag);
    if (!srcMatch) return tag;
    const rawSrc = (srcMatch[2] ?? srcMatch[3] ?? '').trim();
    const m = ATTACH_SRC_RE.exec(rawSrc);
    if (!m) return tag;
    const base = m[1]!;
    const quote = srcMatch[2] !== undefined ? '"' : "'";
    let out = tag.replace(srcMatch[0], `src=${quote}${base}?t=2&v=${DERIVED_VER}${quote}`);
    out = out.replace(/\s(?:srcset|sizes)\s*=\s*("[^"]*"|'[^']*')/gi, '');
    const altMatch = /\balt\s*=\s*("([^"]*)"|'([^']*)')/i.exec(out);
    if (altMatch && alt && isGenericAlt(altMatch[2] ?? altMatch[3] ?? '')) {
      out = out.replace(altMatch[0], `alt="${escAttr(alt)}"`);
    }
    const attrs =
      ` srcset="${base}?t=1&v=${DERIVED_VER} 400w, ${base}?t=2&v=${DERIVED_VER} 1280w"` +
      ` sizes="(max-width: 640px) 92vw, 780px"` +
      (!altMatch && alt ? ` alt="${escAttr(alt)}"` : '') +
      (/\bloading\s*=/i.test(out) ? '' : ' loading="lazy"') +
      (/\bdecoding\s*=/i.test(out) ? '' : ' decoding="async"');
    const selfClosing = /\/\s*>$/.test(out);
    const closeIdx = selfClosing ? out.lastIndexOf('/>') : out.lastIndexOf('>');
    if (closeIdx < 0) return tag;
    const head = out.slice(0, closeIdx).replace(/\s+$/, '');
    return `${head}${attrs}${selfClosing ? ' />' : '>'}`;
  });
}

/** 站点默认分享图（绝对 URL）：后台 logo 优先，未配置回落 /og-default.png */
export function defaultOgImage(setting: Pick<SiteSetting, 'logo_url'> | null | undefined, base: string): string {
  const raw = String(setting?.logo_url ?? '').trim() || DEFAULT_OG_IMAGE;
  if (/^https?:\/\//i.test(raw)) return raw;
  const root = String(base ?? '').replace(/\/+$/, '');
  return `${root}${raw.startsWith('/') ? '' : '/'}${raw}`;
}

function absUrlOf(url: string, origin: string): string {
  const u = String(url ?? '').trim();
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (!origin) return u;
  return `${origin}${u.startsWith('/') ? '' : '/'}${u}`;
}

export function newPageMeta(
  kind: PageMeta['kind'],
  canonical: string,
  setting: SiteSetting,
  entity?: PageMeta['entity'],
): PageMeta {
  /* 站点名称/描述等基础设置支持多语言：SEO 产物固定按站点语言取词 */
  const site = localizedSetting(setting, setting.lang);
  const siteName = plainText(site.sitename);
  let origin = '';
  try {
    origin = new URL(canonical).origin;
  } catch {
    /* canonical 非绝对地址（异常兜底）→ 不拼绝对 URL */
  }
  const logo = setting.logo_url ? String(setting.logo_url) : '';
  const siteLogo = logo ? absUrlOf(logo, origin) : '';
  /* 实体副本：首图统一绝对化（og:image / JSON-LD image 共用），不修改调用方入参 */
  const ent: PageMeta['entity'] = entity ? { ...entity } : undefined;
  if (ent?.image) ent.image = absUrlOf(ent.image, origin);
  const base: Omit<PageMeta, 'title' | 'description'> = {
    kind,
    canonical,
    lang: setting.lang,
    siteName,
    ...(siteLogo ? { siteLogo } : {}),
    head: [],
    jsonLd: [],
    og: {},
    entity: ent,
  };
  /* 站点图标/OG 图：favicon 注入 head；og:image 优先帖子首图 → 后台 logo → 默认分享图 */
  const favicon = setting.favicon_url ? String(setting.favicon_url) : '';
  if (favicon) base.head.push(iconLinkTags(favicon));
  const ogImage = ent?.image || defaultOgImage(setting, origin);
  if (ogImage) base.og['og:image'] = ogImage;
  /**
   * 站点级 title / description 统一走 shared/site-text：
   *  - title 后缀与 meta description 取 **desc**（SEO 专用纯文本），不取 brief（富文本，进 title 会带标签、被截断）；
   *  - 内页 title 补「 - 站点名」，与前端 ThreadPage 的 document.title 同口径（此前只有裸标题）。
   */
  const siteTitle = siteTitleOf(site);
  const siteDesc = siteDescriptionOf(site);
  const withSiteName = (title: string) => {
    const own = plainText(title);
    if (!own) return siteName;
    if (!siteName || own === siteName) return own;
    /* 后台 seo_title 已带站点名（如「版块名 - 关键词 | 319解说」）→ 原样保留，避免 `… | 319解说 - 319解说` */
    if (stripSiteSuffix(own, siteName) !== own) return own;
    return `${own} - ${siteName}`;
  };
  switch (kind) {
    case 'index':
      return { ...base, title: siteTitle, description: siteDesc };
    case 'forum':
      return {
        ...base,
        title: withSiteName(ent?.seoTitle || site.sitename),
        description: ent?.description || siteDesc,
      };
    case 'thread':
      return {
        ...base,
        title: withSiteName(ent?.seoTitle ?? site.sitename),
        description: ent?.description || siteDesc,
      };
    case 'user':
      return { ...base, title: site.sitename, description: siteDesc, noindex: true };
    default:
      return { ...base, title: siteTitle, description: siteDesc };
  }
}

/** 模板串兜底渲染（微秒级；绝不在热路径触发 SSR；失败由调用侧 try/catch 回落） */
export function renderFallbackHtml(meta: PageMeta, bodyHtml: string): string {
  /* og:* 用 property，twitter:* 用 name（X/Twitter 读 name；写 property 时部分抓取器不认） */
  const og = Object.entries(meta.og)
    .map(([k, v]) =>
      k.startsWith('twitter:')
        ? `<meta name="${escAttr(k)}" content="${escAttr(v)}">`
        : `<meta property="${escAttr(k)}" content="${escAttr(v)}">`,
    )
    .join('\n');
  const ld = meta.jsonLd
    .map((j) => `<script type="application/ld+json">${JSON.stringify(j).replace(/</g, '\\u003c')}</script>`)
    .join('\n');
  return [
    '<!doctype html>',
    `<html lang="${escAttr(meta.lang || 'en-us')}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escAttr(meta.title)}</title>`,
    `<link rel="canonical" href="${escAttr(meta.canonical)}">`,
    meta.description ? `<meta name="description" content="${escAttr(meta.description)}">` : '',
    meta.noindex ? '<meta name="robots" content="noindex,follow">' : '',
    og,
    meta.head.join('\n'),
    ld,
    '</head><body>',
    `<div id="root">${bodyHtml}</div>`,
    '</body></html>',
  ]
    .filter(Boolean)
    .join('\n');
}

/* ---------------- 主题页 / 列表页 HTML 片段（生成侧与兜底侧共用） ---------------- */

/** 主题正文 HTML（付费主题剥离 [ttPay] 段正文；免费主题仅去掉历史残留标记） */
export function threadBodyHtml(rawFmt: string | undefined, paid: boolean): string {
  const fmt = String(rawFmt ?? '');
  return paid ? redactPaidBlocks(fmt) : stripPaidMarkers(fmt);
}

/** 主题正文纯文本（description / JSON-LD text 共用） */
export function threadTextOf(rawFmt: string | undefined, paid: boolean): string {
  return plainText(threadBodyHtml(rawFmt, paid));
}

/**
 * 主题页独立 meta description：首帖正文纯文本（截断到 SITE_DESC_MAX）；
 * 正文为空时退回 summary（付费主题不用 summary，防付费段摘要泄漏）；都为空返回 ''（调用方回落站点描述）。
 */
export function threadDescriptionOf(rawFmt: string | undefined, paid: boolean, summary?: string): string {
  const fromBody = clipText(threadTextOf(rawFmt, paid), SITE_DESC_MAX);
  if (fromBody) return fromBody;
  if (paid) return '';
  return clipText(plainText(summary ?? ''), SITE_DESC_MAX);
}

/** 主题首图：优先列表图片组（bbs_thread.image_urls），其次从首帖 HTML 里找第一张站内附件图；无则 '' */
export function firstAttachmentImage(imageUrls: string | undefined, html: string): string {
  for (const raw of String(imageUrls ?? '').split(',')) {
    const u = raw.trim();
    if (/^\/api\/attachments\/\d+\/preview$/.test(u)) return u;
  }
  const m = /<img\b[^>]*\bsrc\s*=\s*["'](?:https?:\/\/[^/"']+)?(\/api\/attachments\/\d+\/preview)(?:\?[^"']*)?["']/i.exec(
    String(html ?? ''),
  );
  return m ? m[1]! : '';
}

export interface ThreadArticleInput {
  tid: number;
  subject: string;
  authorName: string;
  /** 作者 uid；0 / 缺省（匿名帖）不生成作者链接 */
  authorUid?: number;
  createDate: number;
  posts: number;
  views?: number;
  /** 已脱敏、已做图片增强的正文 HTML */
  bodyHtml: string;
  /** 站点主域名（无尾斜杠） */
  site: string;
  t: ApiT;
  forumId?: number;
  forumName?: string;
}

/** 主题页预渲染正文：面包屑（首页 › 版块 › 主题）+ article(h1/作者/时间/回复/查看) + 正文 + 下一页 */
export function buildThreadArticleHtml(x: ThreadArticleInput): string {
  const date = new Date(Number(x.createDate) * 1000).toISOString();
  const posts = Number(x.posts) || 0;
  const crumbs: string[] = [`<a href="${escAttr(`${x.site}/`)}">${escAttr(x.t('seo.home'))}</a>`];
  if (x.forumId && x.forumName) {
    crumbs.push(`<a href="${escAttr(`${x.site}/forum/${x.forumId}`)}">${escAttr(x.forumName)}</a>`);
  }
  crumbs.push(`<span>${escAttr(x.subject)}</span>`);
  const authorLabel = escAttr(x.t('seo.author', { name: x.authorName }));
  const authorHtml =
    x.authorUid && x.authorUid > 0
      ? `<a href="${escAttr(`${x.site}/user/${x.authorUid}`)}" rel="author">${authorLabel}</a>`
      : authorLabel;
  const stats = [
    authorHtml,
    `<time datetime="${date}">${date.slice(0, 10)}</time>`,
    escAttr(x.t('seo.replies', { n: posts })),
  ];
  if (x.views !== undefined && Number.isFinite(Number(x.views))) {
    stats.push(escAttr(x.t('seo.views', { n: Number(x.views) })));
  }
  return (
    `<main><nav aria-label="breadcrumb">${crumbs.join(' › ')}</nav>` +
    `<article><h1>${escAttr(x.subject)}</h1>` +
    `<p>${stats.join(' · ')}</p>` +
    `<div>${x.bodyHtml}</div></article>` +
    (posts > 0
      ? `<p><a href="${escAttr(`${x.site}/thread/${x.tid}/p/2`)}">${escAttr(x.t('seo.nextPage'))}</a></p>`
      : '') +
    `</main>`
  );
}

/** 主题所属版块（名称按站点语言取词）；读取失败返回 null（预渲染不因版块读取失败而中断） */
export async function forumInfoOf(
  cache: Cache,
  db: D1b,
  fid: number | undefined,
  lang: string,
): Promise<{ id: number; name: string } | null> {
  const id = Number(fid ?? 0);
  if (!id) return null;
  try {
    const list = await loadForumlist(cache, db);
    const f = list[id];
    if (!f) return null;
    const name = String(forumNameOf(f.name, normForumNameI18n(f.name_i18n), lang) ?? '').trim();
    return name ? { id, name } : null;
  } catch {
    return null;
  }
}

/** 版块是否有子版块（仅两级；空版块判断 noindex 时用：有子版块的目录页不算空页） */
async function forumHasChildren(cache: Cache, db: D1b, fid: number): Promise<boolean> {
  try {
    const list = await loadForumlist(cache, db);
    return Object.values(list).some((f) => f.fid !== fid && Number(f.parent_fid ?? 0) === fid);
  } catch {
    return false;
  }
}

/** 首页预渲染的版块导航：让爬虫从首页一跳可达全部游客可读版块（此前首页只有主题链接） */
async function forumsNavHtml(
  cache: Cache,
  db: D1b,
  setting: SiteSetting,
  base: string,
  t: ApiT,
): Promise<string> {
  try {
    const [forumlist, grouplist] = await Promise.all([loadForumlist(cache, db), loadGrouplist(cache, db)]);
    const visible = Object.values(forumListAccessFilter(forumlist, 0, grouplist)).sort(forumRankCompare);
    if (!visible.length) return '';
    const items = visible
      .map((f) => {
        const name = forumNameOf(f.name, normForumNameI18n(f.name_i18n), setting.lang) || f.name;
        return `<li><a href="${escAttr(`${base}/forum/${f.fid}`)}">${escAttr(name)}</a></li>`;
      })
      .join('');
    const heading = escAttr(t('seo.forums'));
    return `<nav aria-label="${heading}"><h2>${heading}</h2><ul>${items}</ul></nav>`;
  } catch {
    return '';
  }
}

interface FallbackData {
  meta: PageMeta;
  body: string;
}

/** 各页面类型的最小语义 HTML（无 JS 可提取：h1/文章/链接/时间齐备） */
async function buildFallback(
  route: { kind: 'index' | 'forum' | 'thread' | 'user'; id?: number; page?: number },
  c: { get: (k: string) => unknown; env: Env; req: { url: string } },
): Promise<FallbackData | null> {
  const db = c.get('db') as D1b;
  const cache = c.get('cache') as Cache;
  const setting = await loadSetting(cache, db);
  const t = createApiT(setting.lang);
  const canonical = new URL(c.req.url).pathname;
  // 预渲染 HTML 的 canonical / 翻页绝对链接一律用主域名（后台「站点网址」优先，SITE_URL 兜底）
  const base = canonicalBase(c, setting);
  const rt = `${base}${canonical}`;

  if (route.kind === 'thread' && route.id) {
    const tid = route.id;
    interface ThreadRow {
      subject: string;
      username: string;
      create_date: number;
      posts: number;
      views?: number;
      ok: number;
      content_buy: number;
      anonymous?: number;
      anon_name?: string;
      fid?: number;
      uid?: number;
      summary?: string;
      image_urls?: string;
      last_date?: number;
    }
    const th = await db
      .prepare<ThreadRow>(
        'SELECT subject,username,create_date,last_date,fid,uid,views,posts,ok,content_buy,anonymous,anon_name,summary,image_urls FROM bbs_thread WHERE tid = ?',
      )
      .bind(tid)
      .first<ThreadRow>();
    if (!th) return null; // 主题不存在 → 交回核心 404
    if (Number(th.ok) !== 1) return null; // tt_check：未过审/回收站主题不预渲染（爬虫落到 404）
    const first = await db
      .prepare<{ message_fmt: string }>('SELECT message_fmt FROM bbs_post WHERE tid = ? ORDER BY pid ASC LIMIT 1')
      .bind(tid)
      .first<{ message_fmt: string }>();
    const paid = Number(th.content_buy) > 0;
    const fmt = first?.message_fmt ?? '';
    const forum = await forumInfoOf(cache, db, th.fid, setting.lang);
    const authorName = isAnonymous(th) ? anonNameOf(th) : th.username;
    const authorUid = isAnonymous(th) ? 0 : Number(th.uid ?? 0) || 0;
    const views = th.views === undefined || th.views === null ? undefined : Number(th.views);
    const desc = threadDescriptionOf(fmt, paid, th.summary);
    const text = threadTextOf(fmt, paid);
    const meta = newPageMeta('thread', rt, setting, {
      tid,
      seoTitle: th.subject,
      lastDate: Number(th.last_date ?? th.create_date),
      createdDate: Number(th.create_date),
      ...(desc ? { description: desc } : {}),
      ...(text ? { text: clipText(text, 2000) } : {}),
      authorName,
      authorUid,
      replies: Number(th.posts) || 0,
      ...(views !== undefined && Number.isFinite(views) ? { views } : {}),
      image: firstAttachmentImage(th.image_urls, fmt) || undefined,
      forumId: forum?.id,
      forumName: forum?.name,
    });
    const body = buildThreadArticleHtml({
      tid,
      subject: th.subject,
      authorName,
      authorUid,
      createDate: Number(th.create_date),
      posts: Number(th.posts) || 0,
      views,
      bodyHtml: enhancePrerenderImages(threadBodyHtml(fmt, paid), th.subject),
      site: base,
      t,
      forumId: forum?.id,
      forumName: forum?.name,
    });
    return { meta, body };
  }

  if (route.kind === 'forum' && route.id) {
    const fid = route.id;
    type ForumSeoRow = {
      name: string;
      brief: string;
      seo_title: string;
      seo_keywords: string;
      name_i18n: string;
      brief_i18n: string;
      seo_title_i18n: string;
      seo_keywords_i18n: string;
    };
    const f = await db
      .prepare<ForumSeoRow>(
        'SELECT name,brief,seo_title,seo_keywords,name_i18n,brief_i18n,seo_title_i18n,seo_keywords_i18n FROM bbs_forum WHERE fid = ?',
      )
      .bind(fid)
      .first<ForumSeoRow>();
    if (!f) return null;
    /* 版块文案多语言（0027 / 0028）：SEO 产物固定用站点语言取词（与 setting.lang 一致，不随访客 cookie 变） */
    const forumName = forumNameOf(f.name, normForumNameI18n(f.name_i18n), setting.lang);
    const forumBrief = forumNameOf(f.brief, normNameI18n(f.brief_i18n), setting.lang);
    const seoTitle = forumNameOf(f.seo_title, normNameI18n(f.seo_title_i18n), setting.lang) || forumName;
    const seoKeywords = forumNameOf(f.seo_keywords, normNameI18n(f.seo_keywords_i18n), setting.lang);
    const rows = await db
      .prepare<{ tid: number; subject: string }>(
        'SELECT tid,subject FROM bbs_thread WHERE fid = ? AND ok = 1 ORDER BY last_date DESC LIMIT 50',
      )
      .bind(fid)
      .all();
    /* 版块简介（0028 多语言）优先作本页 description：版块页各自有简介时不该全部复用站点描述。
       简介允许 HTML，进 meta 属性前必须脱标签并限长，否则 content 里会出现 `&lt;br&gt;` 字面量。 */
    const briefText = clipText(plainText(forumBrief), SITE_DESC_MAX);
    const meta = newPageMeta('forum', rt, setting, {
      fid,
      seoTitle,
      seoKeywords,
      ...(briefText ? { description: briefText } : {}),
      items: rows.results.map((t2) => ({ name: t2.subject, url: `${base}/thread/${t2.tid}` })),
    });
    /* 空版块（无已过审主题且无子版块）是薄内容页：noindex,follow 保留链接权重、不参与收录；
       有内容后自动恢复可收录。sitemap 侧同步只收录有主题的版块。 */
    if (!rows.results.length && !(await forumHasChildren(cache, db, fid))) meta.noindex = true;
    const list = rows.results
      .map((t2) => `<li><a href="${escAttr(`${base}/thread/${t2.tid}`)}">${escAttr(t2.subject)}</a></li>`)
      .join('');
    const body =
      `<main><nav aria-label="breadcrumb"><a href="${escAttr(`${base}/`)}">${escAttr(t('seo.home'))}</a> › ` +
      `<span>${escAttr(forumName)}</span></nav>` +
      `<h1>${escAttr(forumName)}</h1><p>${escAttr(forumBrief)}</p><ul>${list}</ul></main>`;
    return { meta, body };
  }

  if (route.kind === 'user' && route.id) {
    const uid = route.id;
    const u = await db
      .prepare<{ username: string }>('SELECT username FROM bbs_user WHERE uid = ?')
      .bind(uid)
      .first<{ username: string }>();
    if (!u) return null;
    const rows = await db
      .prepare<{ tid: number; subject: string }>(
        // 公开用户页不得列出匿名主题，否则可借 SEO 用户页反查匿名作者
        'SELECT tid,subject FROM bbs_thread WHERE uid = ? AND ok = 1 AND anonymous = 0 ORDER BY tid DESC LIMIT 50',
      )
      .bind(uid)
      .all();
    const meta = newPageMeta('user', rt, setting, { uid });
    const list = rows.results
      .map((t2) => `<li><a href="${escAttr(`${base}/thread/${t2.tid}`)}">${escAttr(t2.subject)}</a></li>`)
      .join('');
    return { meta, body: `<main><h1>${escAttr(u.username)}</h1><ul>${list}</ul></main>` };
  }

  // index
  const rows = await db
    .prepare<{ tid: number; subject: string }>('SELECT tid,subject FROM bbs_thread WHERE ok = 1 ORDER BY last_date DESC LIMIT 50')
    .all();
  const meta = newPageMeta('index', rt, setting);
  if (route.page && route.page > 1) meta.noindex = true; // 分页 noindex 保底（§16.2）
  const list = rows.results
    .map((t2) => `<li><a href="${escAttr(`${base}/thread/${t2.tid}`)}">${escAttr(t2.subject)}</a></li>`)
    .join('');
  const site = localizedSetting(setting, setting.lang);
  const nav = await forumsNavHtml(cache, db, setting, base, t);
  return {
    meta,
    body: `<main><h1>${escAttr(site.sitename)}</h1><p>${escAttr(site.brief)}</p>${nav}<ul>${list}</ul></main>`,
  };
}

/**
 * 爬虫预渲染分发（核心管线，seo 插件的 head 贡献在此被消费）：
 * searchbot + 页面路径 → Cache API → R2 seo/{tid}.html → 模板串兜底；异常回落 SPA 壳（next()）。
 * 名单内 AI 爬虫（POLICY_CRAWLERS）额外先过一道插件策略闸门：被后台关掉者在此 403。
 */
type PrerenderCtx = {
  req: { method: string; url: string; path: string; header: (k: string) => string | undefined };
  env: Env;
  get: (k: string) => unknown;
  finalized: boolean;
  res: Response;
};

/** 契约 ①：按注册顺序跑插件中间件；任一插件写入 c.res 即视为接管（返回 true，调用方直接收工） */
async function runExtMiddlewares(c: PrerenderCtx, rt: ExtensionsRuntime): Promise<boolean> {
  for (const mw of rt.middlewares) {
    await mw(c, async () => {});
    if (c.finalized) return true;
  }
  return false;
}

export function prerender() {
  return (async (c: PrerenderCtx, next: () => Promise<void>) => {
    if (c.req.method !== 'GET') return next();
    const ua = c.req.header('user-agent') ?? '';
    const uaClass = classifyUserAgent(ua);
    // 人类请求直通：不装载插件运行时，与改动前同口径（铁律 3 预算）
    if (uaClass === 'human') return next();
    const route = pageRoute(c.req.path);
    if (!route) return next();
    // 命中策略名单的爬虫才需读插件策略；Googlebot/Bingbot 等名单外搜索爬虫走原链路，零额外 KV/D1 读
    const policyHit = matchPolicyCrawler(ua) !== null;
    if (!policyHit && uaClass !== 'searchbot') return next();
    try {
      const cache = c.get('cache') as Cache;
      const db = c.get('db') as D1b;
      let rt: ExtensionsRuntime | null = null;
      if (policyHit) {
        /* 爬虫策略闸门（契约 ① 执行点扩展到「名单内爬虫」）：
           必须先于 Cache API —— 被站长关掉的爬虫即便已有缓存的预渲染产物也不得命中，
           否则「后台禁止 + 正文照给」的错配只是从模板挪到了缓存里。geo 在此把 robots 开关落成 403。 */
        rt = await getExtensions(cache, db);
        if (await runExtMiddlewares(c, rt)) return;
        if (uaClass !== 'searchbot') return next(); // 放行的 AI 爬虫：照旧不给正文，回落 SPA 壳
      }
      // Cache API 前置：命中即出，插件中间件/D1/KV/R2 全部不触达（仅自定义域下真正生效，否则恒 miss）
      const hit = await edgeLookup(c.req.url, 'searchbot');
      if (hit) {
        c.res = hit;
        return;
      }
      if (!rt) {
        rt = await getExtensions(cache, db);
        // 插件中间件先接管（契约 ①）：名单外搜索爬虫走的仍是这条原路径
        if (await runExtMiddlewares(c, rt)) return;
      }
      // thread 预渲染产物：R2 get（I/O 不计 CPU）；只认带当前格式版本标记的产物，旧对象回落模板串
      if (route.kind === 'thread' && route.id) {
        const key = `seo/${route.id}.html`;
        const r2 = c.env.FILES as unknown as { get?: (k: string) => Promise<{ text: () => Promise<string> } | null> };
        const obj = await r2.get?.(key);
        if (obj) {
          const html = await obj.text();
          if (html.includes(SEO_HTML_MARK)) {
            c.res = new Response(html, {
              headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' },
            });
            edgeStore(c.req.url, 'searchbot', html, BOT_HTML_TTL, maybeCtx(c));
            return;
          }
        }
      }
      const fb = await buildFallback(route, c as never);
      if (!fb) return next();
      await rt.bus.emit('render:head', fb.meta);
      const html = renderFallbackHtml(fb.meta, fb.body);
      c.res = new Response(html, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=3600' },
      });
      edgeStore(c.req.url, 'searchbot', html, BOT_HTML_TTL, maybeCtx(c));
      return;
    } catch (err) {
      console.warn('[seo] prerender fallback failed:', err);
      return next(); // 绝不让爬虫拿到 5xx/1102
    }
  }) as never;
}
