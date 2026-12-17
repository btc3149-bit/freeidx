/**
 * 匿名发帖（idx_anon_post 插件）：匿名身份工具与对外脱敏唯一口径。
 *
 * 不变量：
 *  - 真实 uid 始终保留在 bbs_thread.uid / bbs_post.uid（权限、积分、倒排、通知、删除都走真实身份），
 *    匿名只发生在「对外展示」层：uid→0、username→anon_name、avatar→随机预设头像，并带 anonymous 标记；
 *  - 所有公开读路径必须经 publicAuthor / anonNameOf / anonAvatarOf 脱敏，不得直接下发真实
 *    username/avatar/uv/avatar_auto；
 *  - 匿名关系写入后永久有效：插件日后停用也不回退（已发布的匿名帖继续匿名）。
 */
import { t0 } from './i18n';
import type { AnonAuthor } from '@freeidx/shared';
import type { D1b } from './db';

/** 站内预设头像张数（apps/web/public/avatars/0..56.png，与 my/routes 的预设白名单一致） */
export const ANON_AVATAR_PRESET_COUNT = 57;
/** 匿名展示名长度上限（按 Unicode 码点计） */
export const ANON_NAME_MAX = 20;

export interface AnonFields {
  anonymous?: number | string | null;
  anon_name?: string | null;
  anon_avatar?: string | null;
}

/** 行是否匿名（D1 返回 1/0；测试替身缺列时按未匿名处理） */
export function isAnonymous(r: AnonFields | null | undefined): boolean {
  return Number(r?.anonymous ?? 0) === 1;
}

/** 读取匿名随机头像路径（仅接受站内预设头像白名单形态，其余回落空串） */
export function anonAvatarOf(r: AnonFields | null | undefined): string {
  const p = String(r?.anon_avatar ?? '');
  return /^\/avatars\/(?:[0-9]|[1-4][0-9]|5[0-6])\.png$/.test(p) ? p : '';
}

/** 读取匿名展示名（空值兜底为请求语言的默认匿名名） */
export function anonNameOf(r: AnonFields | null | undefined): string {
  const s = String(r?.anon_name ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return s || t0('anon.defaultName');
}

/**
 * 匿名昵称归一：去控制字符、折叠空白、去首尾空；空串回落 fallback（插件默认名 → 内置默认名）；
 * 超过 ANON_NAME_MAX 码点返回 null（调用方抛 VALIDATION_ERROR）。
 */
export function normalizeAnonName(raw: unknown, fallback: string): string | null {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const fb =
    String(fallback ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || t0('anon.defaultName');
  if (!s) return [...fb].slice(0, ANON_NAME_MAX).join('');
  if ([...s].length > ANON_NAME_MAX) return null;
  return s;
}

/** 随机挑选一张站内预设头像（/avatars/0..56.png）：每次匿名发帖随机生成并随帖保存 */
export function pickAnonAvatar(): string {
  const arr = new Uint32Array(1);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(arr);
  else arr[0] = Math.floor(Math.random() * 0xffffffff);
  return `/avatars/${(arr[0] ?? 0) % ANON_AVATAR_PRESET_COUNT}.png`;
}

export interface PublicAuthor {
  uid: number;
  username: string;
  avatar: number;
  anonymous?: true;
  avatar_auto?: string;
}

/**
 * 对外展示的作者身份：匿名行返回脱敏身份（uid=0 / 匿名展示名 / 随机预设头像 + anonymous 标记），
 * 非匿名行原样返回真实作者字段。
 */
export function publicAuthor(
  row: AnonFields | null | undefined,
  real: { uid: number; username: string; avatar: number },
): PublicAuthor {
  if (!isAnonymous(row)) return real;
  const avatarAuto = anonAvatarOf(row);
  return {
    uid: 0,
    username: anonNameOf(row),
    avatar: 0,
    anonymous: true,
    ...(avatarAuto ? { avatar_auto: avatarAuto } : {}),
  };
}

/** 在线口径：bbs_session.last_date 距今 15 分钟内（与 /api/users/:uid、/api/online 同源同窗） */
const ANON_ONLINE_WINDOW = 900;

/**
 * 匿名主题作者卡资料（「同用户名归并」口径）：
 *  - 匿名内容按匿名展示名（anon_name）聚合：主题数 = 匿名主题数、帖子数 = 匿名回帖数（不含首帖）；
 *  - 站内若存在同用户名的注册用户（bbs_user.username === 匿名展示名），把该用户的
 *    uid / gid / 用户组 / 在线态 / V 头衔并入，其实名主题与实名回帖统计也累加进同一份数字
 *    ——「遇到同用户名的」时统计一并增加，卡片与正常用户完全同构；
 *  - 没有同名用户时 uid=0 / gid=0 / groupName='' / online=false，前端仍按同一张作者卡渲染。
 *
 * 只统计公开可见（ok=1）的内容；真实作者 uid 不参与查询（匿名帖的 bbs_thread.uid/bbs_post.uid
 * 仍只用于权限与积分判定，绝不对外）。
 */
export async function loadAnonAuthor(
  db: D1b,
  grouplist: Record<number, Record<string, number | string>>,
  rawName: string | null | undefined,
): Promise<AnonAuthor> {
  const name = anonNameOf({ anon_name: rawName });
  const ts = Math.floor(Date.now() / 1000);
  // 三条互不依赖的只读查询合并进单次 D1 batch（1 次子请求 / 1 轮往返，原为 3 个并行子请求）
  const [rUser, rCounts, rSess] = await db.batch([
    db.prepare('SELECT uid,gid,v FROM bbs_user WHERE username = ?').bind(name),
    db.prepare(
      `SELECT
        (SELECT COUNT(*) FROM bbs_thread WHERE anonymous = 1 AND anon_name = ? AND ok = 1) AS anon_threads,
        (SELECT COUNT(*) FROM bbs_post WHERE anonymous = 1 AND anon_name = ? AND isfirst = 0 AND ok = 1) AS anon_posts,
        (SELECT COUNT(*) FROM bbs_thread WHERE anonymous = 0 AND uid = (SELECT uid FROM bbs_user WHERE username = ?) AND ok = 1) AS user_threads,
        (SELECT COUNT(*) FROM bbs_post WHERE anonymous = 0 AND isfirst = 0 AND ok = 1 AND uid = (SELECT uid FROM bbs_user WHERE username = ?)) AS user_posts`,
    ).bind(name, name, name, name),
    db
      .prepare(
        'SELECT last_date FROM bbs_session WHERE uid = (SELECT uid FROM bbs_user WHERE username = ?) ORDER BY last_date DESC LIMIT 1',
      )
      .bind(name),
  ]);
  const user = (rUser?.results?.[0] ?? null) as { uid: number; gid: number; v: string } | null;
  const counts = (rCounts?.results?.[0] ?? null) as
    | { anon_threads: number; anon_posts: number; user_threads: number; user_posts: number }
    | null;
  const sess = (rSess?.results?.[0] ?? null) as { last_date: number } | null;
  const uid = user ? Number(user.uid) : 0;
  const gid = uid > 0 ? Number(user?.gid ?? 0) : 0;
  const v = uid > 0 ? String(user?.v ?? '0') : '0';
  return {
    uid,
    gid,
    groupName: uid > 0 ? String(grouplist[gid]?.name ?? '') : '',
    username: name,
    threads: Number(counts?.anon_threads ?? 0) + Number(counts?.user_threads ?? 0),
    posts: Number(counts?.anon_posts ?? 0) + Number(counts?.user_posts ?? 0),
    online: Number(sess?.last_date ?? 0) > ts - ANON_ONLINE_WINDOW,
    ...(v !== '0' ? { v } : {}),
  };
}
