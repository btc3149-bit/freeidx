#!/usr/bin/env node
/**
 * 一次性回填旧附件的派生图（缩略图 400px + 正文中图 960px，均为 WebP）。
 *
 * 背景：Workers 免费层没有图像编解码器（Cloudflare Image Resizing 未启用时也无法按需缩放）。
 *  - 网页端新上传的图片由浏览器 canvas 生成 thumb/medium 随原件上传；
 *  - 历史外链转存（remote.ts）与早期上传只有原图 → 列表 `?t=1&nb=1` 缺缩略图会走占位图，
 *    正文 `?t=2` 回退原图（单张 170KB–730KB）。
 * 本脚本在本地/GitHub Actions 用 sharp 生成缺失的派生图并写回 R2，不需要改数据库。
 *
 * 用法（仓库根目录）：
 *   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... node scripts/backfill-attach-derivatives.mjs
 *   可选参数：--dry-run  --only=31,34,35  --limit=50
 * 依赖：sharp（复用 wrangler 的依赖，无需单独安装）与 wrangler CLI（走 Cloudflare REST + R2）。
 */
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API_DIR = join(ROOT, 'apps', 'api');
const BUCKET = 'freeidx-files';
const THUMB_MAX_BYTES = 65_536;
const MEDIUM_MAX_BYTES = 240_000;

const args = new Map();
for (const a of process.argv.slice(2)) {
  if (!a.startsWith('--')) continue;
  const [k, v] = a.slice(2).split('=');
  args.set(k, v ?? '1');
}
const dryRun = args.has('dry-run');
const only = new Set(
  (args.get('only') ?? '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0),
);
const limit = Math.max(1, Number(args.get('limit') ?? 0) || Number.MAX_SAFE_INTEGER);

const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!account || !token) {
  console.error('缺少 CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN（需要 D1 读 + R2 读写权限）');
  process.exit(1);
}

const apiReq = createRequire(join(API_DIR, 'package.json'));
const wranglerPkg = apiReq.resolve('wrangler/package.json');
const req = createRequire(wranglerPkg);
const sharp = req('sharp');
const wranglerBin = join(dirname(wranglerPkg), 'bin', 'wrangler.js');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' };

function wrangler(argv) {
  const r = spawnSync(process.execPath, [wranglerBin, ...argv], {
    cwd: API_DIR,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { ok: r.status === 0, out: r.stdout ?? '', err: r.stderr ?? '' };
}

async function cfApi(path, init) {
  const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = await res.json();
  if (!body?.success) throw new Error(`Cloudflare API ${path} 失败: ${JSON.stringify(body?.errors ?? body)}`);
  return body.result;
}

async function listAttachments() {
  const dbs = await cfApi(`/accounts/${account}/d1/database?per_page=100`);
  const db = dbs.find((d) => d.name === 'freeidx');
  if (!db) throw new Error('找不到名为 freeidx 的 D1 数据库');
  const result = await cfApi(`/accounts/${account}/d1/database/${db.uuid}/query`, {
    method: 'POST',
    body: JSON.stringify({
      sql: "SELECT aid, filename FROM bbs_attach WHERE isimage = 1 AND status = 1 AND filename LIKE 'attach/%' ORDER BY aid",
    }),
  });
  const rows = result?.[0]?.results ?? [];
  return rows.map((r) => ({ aid: Number(r.aid), filename: String(r.filename) }));
}

async function encodeWithin(img, startSide, maxBytes) {
  let side = startSide;
  for (;;) {
    const buf = await img
      .clone()
      .rotate()
      .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    if (buf.length <= maxBytes || side <= 120) return buf;
    side = Math.max(120, Math.floor(side * 0.75));
  }
}

function r2Get(key, file) {
  return wrangler(['r2', 'object', 'get', `${BUCKET}/${key}`, '--file', file, '--remote']);
}

function r2Put(key, file) {
  return wrangler([
    'r2', 'object', 'put', `${BUCKET}/${key}`, '--file', file, '--content-type', 'image/webp', '--remote', '--force',
  ]);
}

function exists(ok, file) {
  try {
    return ok && statSync(file).size > 0;
  } catch {
    return false;
  }
}

const tmp = mkdtempSync(join(tmpdir(), 'fi-backfill-'));
const tmpFile = (name) => join(tmp, name);
let scanned = 0;
let filled = 0;
let skipped = 0;
let failed = 0;
try {
  const all = await listAttachments();
  for (const { aid, filename } of all) {
    if (only.size && !only.has(aid)) continue;
    if (filled + skipped >= limit) break;
    scanned++;
    const thumbPath = tmpFile(`thumb-${aid}.webp`);
    const mediumPath = tmpFile(`medium-${aid}.webp`);
    const hasThumb = exists(r2Get(`attach/thumb/${aid}.webp`, thumbPath).ok, thumbPath);
    const hasMedium = exists(r2Get(`attach/medium/${aid}.webp`, mediumPath).ok, mediumPath);
    if (hasThumb && hasMedium) {
      skipped++;
      continue;
    }
    if (dryRun) {
      console.log(`[dry-run] aid=${aid} 缺${hasThumb ? '' : ' thumb'}${hasMedium ? '' : ' medium'} ${filename}`);
      skipped++;
      continue;
    }
    try {
      const origPath = tmpFile(`orig-${aid}`);
      const got = r2Get(filename, origPath);
      if (!got.ok || !exists(true, origPath)) throw new Error(`读取原图失败: ${got.err.trim().slice(0, 200)}`);
      const img = sharp(readFileSync(origPath));
      const meta = await img.metadata();
      const maxSide = Math.max(meta.width ?? 0, meta.height ?? 0);
      if (!meta.width || !meta.height) throw new Error('无法解析图片尺寸');
      if (!hasThumb) {
        const buf = await encodeWithin(img, 400, THUMB_MAX_BYTES);
        const p = tmpFile(`thumb-${aid}.webp`);
        writeFileSync(p, buf);
        const put = r2Put(`attach/thumb/${aid}.webp`, p);
        if (!put.ok) throw new Error(`写 thumb 失败: ${put.err.trim().slice(0, 200)}`);
      }
      if (!hasMedium && maxSide > 400) {
        const buf = await encodeWithin(img, 960, MEDIUM_MAX_BYTES);
        const p = tmpFile(`medium-${aid}.webp`);
        writeFileSync(p, buf);
        const put = r2Put(`attach/medium/${aid}.webp`, p);
        if (!put.ok) throw new Error(`写 medium 失败: ${put.err.trim().slice(0, 200)}`);
      }
      filled++;
      console.log(`[ok] aid=${aid} thumb=${hasThumb ? '已有' : '已生成'} medium=${hasMedium || maxSide <= 400 ? '已有/无需' : '已生成'} ${filename}`);
    } catch (e) {
      failed++;
      console.warn(`[fail] aid=${aid}: ${e instanceof Error ? e.message : e}`);
    } finally {
      rmSync(tmpFile(`orig-${aid}`), { force: true });
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`完成：扫描 ${scanned}，回填 ${filled}，跳过 ${skipped}，失败 ${failed}${dryRun ? '（dry-run 未写入）' : ''}`);
if (failed) process.exitCode = 1;
