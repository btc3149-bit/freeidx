/**
 * 正文图片的「派生图」增强（纯字符串变换，在注入 innerHTML 之前同步执行）。
 *
 * 背景：帖子正文里的图片是 `/api/attachments/{aid}/preview`（原图，实测单张 170KB–730KB），
 * 而多数附件其实已带 400px 缩略图（5–18KB WebP）；只看正文却要下载数百 KB 原图。
 * 这里把站内附件图改写为：
 *  - `src="...?t=2"`：服务端按「1280px/原尺寸压缩中图 → 缺失时回退原图」返回（正文列宽约 800px，
 *    不拿 400px 缩略图充当正文图，否则图会按原生 400px 宽显示变小/看不清）；
 *  - `srcset="...?t=1 400w, ...?t=2 1280w"` + `sizes`：窄屏移动端选 400w 缩略图；
 *    小尺寸图无缩略图时 `?t=1` 回退到原尺寸压缩中图，不会缩尺寸（桌面/平板选 1280w 中图）；
 *  - `data-full=".../preview"`：点击时由 PostHtml 打开原图（不占首屏流量）。
 * 外链图、表情 `/emoicon/*`、`/files/*` 一律不动；重复调用幂等（data-fi-img 标记跳过）。
 */
const IMG_TAG_RE = /<img\b[^>]*>/gi;
const SRC_ATTR_RE = /\bsrc\s*=\s*("([^"]*)"|'([^']*)')/i;
const ATTACH_SRC_RE = /^(?:https?:\/\/[^/\s]+)?(\/api\/attachments\/\d+\/preview)(?:\?[^"'<>]*)?$/i;
const SRCSET_ATTR_RE = /\s(?:srcset|sizes)\s*=\s*("[^"]*"|'[^']*')/gi;
/** 派生图 URL 版本号：返回内容/回退链有变更时递增，绕开已缓存旧响应（尤其 immutable 的缩略图/中图） */
const DERIVED_VER = '2';

export function enhancePostHtml(html: string): string {
  if (!html || !html.includes('/api/attachments/')) return html;
  return html.replace(IMG_TAG_RE, (tag) => {
    if (/\bdata-fi-img\s*=/i.test(tag)) return tag;
    const srcMatch = SRC_ATTR_RE.exec(tag);
    if (!srcMatch) return tag;
    const rawSrc = (srcMatch[2] ?? srcMatch[3] ?? '').trim();
    const m = ATTACH_SRC_RE.exec(rawSrc);
    if (!m) return tag;
    const base = m[1]!;
    const quote = srcMatch[2] !== undefined ? '"' : "'";
    let out = tag.replace(srcMatch[0], `src=${quote}${base}?t=2&v=${DERIVED_VER}${quote}`);
    out = out.replace(SRCSET_ATTR_RE, '');
    const attrs =
      ` srcset="${base}?t=1&v=${DERIVED_VER} 400w, ${base}?t=2&v=${DERIVED_VER} 1280w"` +
      ` sizes="(max-width: 640px) 33vw, 780px"` +
      ` data-full="${base}" data-fi-img="1"` +
      (/\bloading\s*=/i.test(out) ? '' : ' loading="lazy"') +
      (/\bdecoding\s*=/i.test(out) ? '' : ' decoding="async"');
    const selfClosing = /\/\s*>$/.test(out);
    const closeIdx = selfClosing ? out.lastIndexOf('/>') : out.lastIndexOf('>');
    if (closeIdx < 0) return tag;
    const head = out.slice(0, closeIdx).replace(/\s+$/, '');
    return `${head}${attrs}${selfClosing ? ' />' : '>'}`;
  });
}
