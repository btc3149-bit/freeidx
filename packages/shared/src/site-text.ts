/**
 * 基础设置文案多语言（后台「基础设置」：站点名称 / 站点介绍 / 关闭原因 / 关键词 / 站点描述 / 标题定位短语）。
 *
 * 存储：kv setting 的 `sitename_i18n` / `brief_i18n` / `runlevel_reason_i18n` / `kw_i18n` / `desc_i18n` /
 * `title_tagline_i18n`，值形如 `{"zh-cn":"…","en-us":"…"}`（与版块名、导航项名同一套 NameI18nMap）。
 * 主字段（sitename 等）仍是缺省文案：未配置当前语言时回退它。
 */
import { nameI18nOf } from './forum-name';
import type { SiteSetting } from './api-types';

/** 可多语言的基础设置文本字段（SiteSetting 字段名） */
export const SITE_TEXT_FIELDS = ['sitename', 'brief', 'runlevelReason', 'kw', 'desc', 'titleTagline'] as const;
export type SiteTextField = (typeof SITE_TEXT_FIELDS)[number];

/** 展示用取词：6 个文本字段按 lang 覆盖，其余字段（图片/开关/语言等）原样透传 */
export function localizedSetting(setting: SiteSetting, lang: string): SiteSetting {
  return {
    ...setting,
    sitename: nameI18nOf(setting.sitename, setting.sitenameI18n, lang),
    brief: nameI18nOf(setting.brief, setting.briefI18n, lang),
    kw: nameI18nOf(setting.kw, setting.kwI18n, lang),
    desc: nameI18nOf(setting.desc, setting.descI18n, lang),
    titleTagline: nameI18nOf(setting.titleTagline ?? '', setting.titleTaglineI18n, lang),
    runlevelReason: nameI18nOf(setting.runlevelReason ?? '', setting.runlevelReasonI18n, lang),
  };
}

/* ---------------- 站点级 title / description（SEO、GEO 与标签页标题共用口径） ----------------
 *
 * 三个字段的分工：
 *  - `titleTagline`（标题定位短语）：SEO 专用、多语言，直接拼成 `<title>` 的「站点名称 - 定位短语」；
 *    单独成字段是为了不让长描述被硬截断成半句话（如英文描述截成 "Claim free AI model"、丢掉 tokens）；
 *  - `desc`（站点描述）：SEO 专用纯文本、「一句话说清本站」→ 进 `<meta description>`、OG 描述与 AI 摘要；
 *    未配置 titleTagline 时也回退从这里自动截取（按视觉宽度 + 标点/词边界断句）；
 *  - `brief`（站点介绍）：允许 HTML / 多行 / 长段落，属于页面正文 → 只在 desc 缺失时兜底，且必须先脱标签。
 *
 * 服务端预渲染（newPageMeta）、SPA 壳（injectShell）与前端首帧（Layout）都调这里，
 * 保证「爬虫拿到的 title」与「用户看到的标签页标题」逐字一致。
 */

/** 标题定位短语视觉宽度上限：中文/全角记 2、英文/半角记 1（约 25 个汉字或 50 个拉丁字符，含站名后接近 SERP 约 30 汉字 / 60 字符的展示宽度） */
export const SITE_TITLE_TAGLINE_MAX = 50;

/** meta description 字数上限（Google 桌面约 155 字符、中文约 78 字，超出被截断） */
export const SITE_DESC_MAX = 120;

/** 富文本 → 单行纯文本：brief 允许 HTML，进 title/属性前必须脱标签并压缩空白 */
export function plainText(html: string): string {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 按字数上限收尾，优先断在标点/空格处（避免把词切成两半） */
export function clipText(s: string, max: number): string {
  const text = s.trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const at = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf('、'), cut.lastIndexOf(','), cut.lastIndexOf(' '));
  return (at >= max / 2 ? cut.slice(0, at) : cut).trim();
}

/** 字符视觉宽度（近似 SERP 字宽）：CJK / 全角标点记 2，其余记 1 */
function charWidth(ch: string): number {
  return /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(ch)
    ? 2
    : 1;
}

/**
 * 标题定位短语：按视觉宽度截断（中文/全角 2、英文/半角 1），优先断在最靠后的标点或空格处
 * （避免把英文单词或中文词组切成两半），并去掉尾部残留标点。
 */
export function clipTitleTagline(s: string, maxWidth = SITE_TITLE_TAGLINE_MAX): string {
  const text = plainText(s);
  if (!text) return '';
  let width = 0;
  let end = text.length;
  for (let i = 0; i < text.length; i++) {
    const w = charWidth(text.charAt(i));
    if (width + w > maxWidth) {
      end = i;
      break;
    }
    width += w;
  }
  if (end >= text.length) return text;
  const head = text.slice(0, end);
  /* 在预算内找最靠后的断点（标点/空格）；断点太靠前（不足一半）就不强行断，直接按宽度切 */
  const breaks = /[\s，,、；;：:。.!！?？|｜·/]/g;
  let cut = -1;
  let m: RegExpExecArray | null;
  while ((m = breaks.exec(head))) cut = m.index;
  let out = cut >= head.length / 2 ? head.slice(0, cut) : head;
  out = out.replace(/[\s，,、；;：:。.;\-—–|｜·]+$/g, '').trim();
  return out || head.trim();
}

/** 站点的「一句话定位」：desc 优先，缺失时退回 brief 的纯文本；两者皆空返回空串 */
export function siteTaglineOf(setting: Pick<SiteSetting, 'desc' | 'brief'>): string {
  return plainText(setting.desc) || plainText(setting.brief);
}

/**
 * 站点级 `<title>`：`站点名称 - 定位短语`。
 * 定位短语优先取后台配置的 `titleTagline`（独立多语言字段，避免长描述被硬截断成半句）；
 * 留空时回退从 desc（缺失退回 brief）自动截取，按视觉宽度断在标点/词边界。
 * 站名为空、或定位短语与站名重复时只返回其一，避免 `319解说 - 319解说` 这类无信息标题。
 */
export function siteTitleOf(
  setting: Pick<SiteSetting, 'sitename' | 'desc' | 'brief'> & Partial<Pick<SiteSetting, 'titleTagline'>>,
): string {
  const name = plainText(setting.sitename);
  const own = plainText(setting.titleTagline ?? '');
  const tagline = clipTitleTagline(own || siteTaglineOf(setting));
  if (!tagline || tagline === name) return name || tagline;
  return name ? `${name} - ${tagline}` : tagline;
}

/**
 * 去掉标题尾部已经带上的站点名后缀（` - 站点名` / `| 站点名` / `｜ 站点名` / `_ 站点名` / `— 站点名`）。
 * 后台版块 SEO 标题常写成「版块名 - 关键词 | 319解说」，配合 withSiteName 追加会导致 `… | 319解说 - 319解说`；
 * 落库值与面包屑都用本函数剥掉重复后缀，返回空串时原样返回输入。
 */
export function stripSiteSuffix(title: string, siteName: string): string {
  const t = String(title ?? '').trim();
  const n = String(siteName ?? '').trim();
  if (!t || !n) return t;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\s*(?:[-–—|｜_]|::)\\s*${esc}\\s*$`, 'i');
  return t.replace(re, '').trim() || t;
}

/** 站点级 `<meta description>`：desc 优先，缺失时退回 brief 的纯文本，再压缩到上限 */
export function siteDescriptionOf(setting: Pick<SiteSetting, 'desc' | 'brief'>): string {
  return clipText(siteTaglineOf(setting), SITE_DESC_MAX);
}
