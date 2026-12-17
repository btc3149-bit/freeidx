/**
 * 头像客户端裁切/缩放：后端 POST /api/me/avatar 限 40KB base64 前的字节，
 * 故上传前用 canvas 居中裁成正方形、缩放到目标边长，并迭代缩小直到 ≤maxBytes，输出 image/png dataURL。
 */
import { uiT } from './api';

const AVATAR_MAX_BYTES = 40_000;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(uiT('image_decode_failed')));
    };
    img.src = url;
  });
}

function dataUrlBytes(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((b64.length * 3) / 4);
}

function drawSquare(img: HTMLImageElement, dim: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(uiT('canvas_unavailable'));
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, dim, dim);
  return canvas.toDataURL('image/png');
}

export async function fileToPngDataUrlResize(file: File, size = 128, maxBytes = AVATAR_MAX_BYTES): Promise<string> {
  const img = await loadImage(file);
  let dim = size;
  let url = drawSquare(img, dim);
  while (dataUrlBytes(url) > maxBytes && dim > 24) {
    dim = Math.max(24, Math.floor(dim * 0.8));
    url = drawSquare(img, dim);
  }
  return url;
}

/* ---------------- 列表缩略图（性能项 C6） ----------------
 * 主题列表里的 <img> 只有 100px 高，却直接引原图（实测单张 410KB，占满整页流量）。
 * 缩略图在**客户端**生成后随原件一起上传：Workers 没有图像编解码器，服务端只能校验与落盘。
 */

/** 长边上限：列表三列栅格在 2x 屏下约 320px，400 足够；与服务端 ATTACH_THUMB_MAX_BYTES 对齐 */
const THUMB_MAX_SIDE = 400;
const THUMB_MAX_BYTES = 60_000;
/** 正文中图：正文列宽约 800px，1280 覆盖 1x 屏并留高分屏余量；与服务端 ATTACH_MEDIUM_MAX_BYTES 对齐 */
const INLINE_MAX_SIDE = 1280;
/** 大图缩放的下限：压体积到 960px 仍超预算时不再继续缩小，避免正文图被压得太糊 */
const INLINE_MIN_SIDE = 960;
const INLINE_MAX_BYTES = 320_000;
/** 原始文件 ≤30KB 视为已经足够小：不生成派生图，直接用原图 */
const SKIP_PROCESS_MAX_BYTES = 30_000;
/** 长边 ≤1280 的小尺寸图片只做「原尺寸压缩」，不做缩放；只有超过此值的大图才缩放 */
const SMALL_IMAGE_MAX_SIDE = INLINE_MAX_SIDE;
/** 体积超预算时逐级降低编码质量（质量降档优先于继续缩尺寸） */
const QUALITY_STEPS = [0.8, 0.68, 0.56, 0.45] as const;

/**
 * 按目标长边与质量编码 WebP：maxSide=null 表示保持原始宽高（只压缩不缩放）。
 * 不放大：原图小于 maxSide 时按原尺寸编码。
 */
function drawScaledWebp(img: HTMLImageElement, maxSide: number | null, quality = 0.8): Promise<Blob | null> {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return Promise.resolve(null);
  const scale = maxSide === null ? 1 : Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/webp', quality);
  });
}

/**
 * 生成列表缩略图（WebP）：长边 ≤400px，超过 60KB 逐级缩小。
 *
 * 返回 null 的三种情况都表示「放弃缩略图」，上传照常进行、列表回退原图——
 * 缩略图是纯优化，任何环节失败都不该影响功能：
 *  - 解码失败（损坏文件 / 非图片）；
 *  - 编码失败或浏览器不支持 WebP 编码（Safari 老版本 toBlob 会退回 PNG）；
 *  - 缩到 120px 仍然超限（近乎纯噪点的图，缩略图不会比原图小多少）。
 */
export async function fileToWebpThumb(file: File, maxSide = THUMB_MAX_SIDE): Promise<Blob | null> {
  try {
    const img = await loadImage(file);
    return await encodeWebpWithin(img, maxSide, THUMB_MAX_BYTES);
  } catch {
    return null;
  }
}

/** 同一张图按体积预算逐级缩小编码为 WebP；编码失败/浏览器不支持 WebP 返回 null */
async function encodeWebpWithin(img: HTMLImageElement, startSide: number, maxBytes: number): Promise<Blob | null> {
  let side = startSide;
  for (;;) {
    const blob = await drawScaledWebp(img, side);
    // 服务端按 RIFF/WEBP 魔数校验，非 WebP 一律丢弃，这里提前拦下省一次无效上传
    if (!blob || blob.type !== 'image/webp') return null;
    if (blob.size <= maxBytes || side <= 120) return blob;
    side = Math.max(120, Math.floor(side * 0.75));
  }
}

/** 按质量逐级压缩（保持原始宽高，不缩放），返回体积最小的合格结果；全部超限返回 null */
async function encodeCompressOnly(img: HTMLImageElement, maxBytes: number): Promise<Blob | null> {
  let best: Blob | null = null;
  for (const q of QUALITY_STEPS) {
    const blob = await drawScaledWebp(img, null, q);
    if (!blob || blob.type !== 'image/webp') return null;
    if (!best || blob.size < best.size) best = blob;
    if (blob.size <= maxBytes) return blob;
  }
  return best && best.size <= maxBytes ? best : null;
}

/**
 * 正文中图：
 *  - 小尺寸（长边 ≤1280，但文件 >30KB）：原尺寸 WebP 压缩，绝不缩小尺寸；
 *  - 大图（长边 >1280）：缩到 1280px，体积超预算时先降质量，再逐级缩尺寸但最低 960px，
 *    避免为了压体积把正文图压得太小导致看不清。
 */
async function encodeInlineImage(img: HTMLImageElement): Promise<Blob | null> {
  const maxSide = Math.max(img.naturalWidth, img.naturalHeight);
  if (maxSide <= SMALL_IMAGE_MAX_SIDE) return encodeCompressOnly(img, INLINE_MAX_BYTES);
  let side = INLINE_MAX_SIDE;
  let last: Blob | null = null;
  for (;;) {
    for (const q of QUALITY_STEPS) {
      const blob = await drawScaledWebp(img, side, q);
      if (!blob || blob.type !== 'image/webp') return null;
      last = blob;
      if (blob.size <= INLINE_MAX_BYTES) return blob;
    }
    if (side <= INLINE_MIN_SIDE) break;
    side = Math.max(INLINE_MIN_SIDE, Math.floor(side * 0.85));
  }
  return last && last.size <= INLINE_MAX_BYTES ? last : null;
}

/**
 * 一次解码生成「列表缩略图 + 正文中图」两张 WebP（以及原图宽高）：
 *  - 原文件 ≤30KB：不处理（返回 null 派生图，直接使用原图；小图缩了反而看不清）；
 *  - 小尺寸（长边 ≤1280）且 >30KB：只压缩不缩放，生成原尺寸 WebP 作中图，不生成 400px 缩略图
 *    （列表 `?t=1` 会优先用缩略图、缺失再用中图，同样拿到压缩版）；尺寸不变清晰度不变；
 *  - 大图（长边 >1280）：缩放到 1280px 以内（最低 960px）生成中图 + 400px 缩略图；
 *  - 压缩后不比原图小则丢弃派生图，回退原图；失败不影响上传。
 */
export async function fileToImageDerivatives(
  file: File,
): Promise<{ w: number; h: number; thumb: Blob | null; medium: Blob | null }> {
  let img: HTMLImageElement;
  try {
    img = await loadImage(file);
  } catch {
    return { w: 0, h: 0, thumb: null, medium: null };
  }
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return { w: 0, h: 0, thumb: null, medium: null };
  if (file.size <= SKIP_PROCESS_MAX_BYTES) return { w, h, thumb: null, medium: null };
  const maxSide = Math.max(w, h);
  const isSmall = maxSide <= SMALL_IMAGE_MAX_SIDE;
  const thumb = isSmall ? null : await encodeWebpWithin(img, THUMB_MAX_SIDE, THUMB_MAX_BYTES);
  let medium = await encodeInlineImage(img);
  if (medium && medium.size >= file.size) medium = null;
  return { w, h, thumb, medium };
}
