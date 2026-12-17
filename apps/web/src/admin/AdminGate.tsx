/**
 * 后台入口闸门（AdminLayout 的骨架前置）：只有「已登录 且 gid=1」的访问者才看得到后台骨架
 * （侧栏/顶栏/页脚），其余状态一律只渲染一屏居中的卡片，不露后台版式：
 *   - 未登录 → 登录框（账号 + 口令 + Turnstile），直接走 store.signIn；
 *   - 已登录但 gid≠1 → 无权限卡（回前台首页）；
 *   - bootstrap 未落地 → 居中占位（不先闪出后台骨架）。
 * 为什么这里直接登录就够了：POST /api/auth/login 在 gid=1 时一并下发 `admin_at` 双 Cookie
 * （apps/api/src/modules/auth/routes.ts → grant()），所以前台登录成功即带后台轨（旧的重验态同时清掉，
 * 进骨架前由会话探针按新 Cookie 确认）；已登录但 admin_at 过期（1h 闲置/改密吊销）由 api 层统一转成
 * 强制重验态（loginModal.reauth），AdminLayout 撤掉骨架、整屏只弹 AdminLoginModal。
 * 明文不出前端：store.signIn 内部做 md5 预哈希（§8.4），与前台登录同口径。
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../store/auth';
import { apiErrorMessage } from '../lib/errors';
import { Turnstile } from '../components/Turnstile';
import { Icon } from '../components/icons';
import { useAdminT } from './t';
import { useAdminLoginModal } from './loginModal';
import { Button, LinkButton, cx, inputCls } from './ui';
import brandWordmark from '../assets/brand-wordmark.svg';

/** 全屏居中容器：后台自有令牌（.theme-adm）+ 浅灰内容底，不套任何后台骨架 */
function GateScreen({ children }: { children: ReactNode }) {
  return (
    <div className="theme-adm flex min-h-dvh items-center justify-center bg-canvas p-4 text-ink">
      {children}
    </div>
  );
}

/** bootstrap 未落地：只显示居中加载占位，不提前渲染侧栏/顶栏 */
export function AdminGateLoading() {
  const t = useAdminT();
  return (
    <GateScreen>
      <p className="m-0 text-sm text-muted">{t('loading', '加载中')}…</p>
    </GateScreen>
  );
}

/** 未登录：全屏只有一张登录框（品牌头 + 账号/口令 + Turnstile + 登录钮） */
export function AdminLoginGate() {
  const t = useAdminT();
  const signIn = useAuth((s) => s.signIn);
  const setting = useAuth((s) => s.setting);

  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [tsNonce, setTsNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !account.trim() || !password) return;
    setBusy(true);
    setErr('');
    try {
      // 成功后 me 落 store → AdminLayout 重渲染：gid=1 立刻进骨架，其馀落无权限卡
      await signIn({ account: account.trim(), password, turnstileToken: token || undefined });
      // 前台登录在 gid=1 时一并签发全新 admin_at（apps/api/src/modules/auth/routes.ts → grant()），
      // 旧的重验态一并清掉；进骨架前由会话探针按新 Cookie 确认（正常一次通过）
      useAdminLoginModal.getState().clearReauth();
    } catch (ex) {
      setErr(apiErrorMessage(ex));
    } finally {
      // token 一次性（siteverify 校验即消耗）⇒ 不论成败都重挂换发，否则密码错一次后无法重试
      setToken('');
      setTsNonce((n) => n + 1);
      setBusy(false);
    }
  };

  return (
    <GateScreen>
      <form
        onSubmit={(e) => void submit(e)}
        className="w-full max-w-[380px] rounded-[8px] bg-surface px-6 py-8 shadow-adm-card"
      >
        {/* 品牌区：与侧栏品牌区同口径（有 logo_url 用图，否则用自绘 319解说 字标） */}
        <div className="flex h-9 items-center justify-center">
          {setting?.logo_url ? (
            <img src={String(setting.logo_url)} alt={setting.sitename} className="h-[36px] rounded-full" />
          ) : (
            <img src={brandWordmark} alt={setting?.sitename || '319解说'} className="h-[30px] w-auto" />
          )}
        </div>
        <h1 className="m-0 mt-4 text-center text-[17px] font-medium leading-normal text-ink">
          {t('admin_login', '管理登陆')}
        </h1>

        <div className="mt-5 space-y-3">
          <input
            type="text"
            name="account"
            autoFocus
            autoComplete="username"
            placeholder={t('email_or_username', '邮箱/用户名')}
            aria-label={t('email_or_username', '邮箱/用户名')}
            value={account}
            onChange={(e) => setAccount(e.target.value)}
            disabled={busy}
            className={inputCls}
          />
          {/* 明文仅存于此，提交前由 store.signIn 走 md5 预哈希（§8.4） */}
          <input
            type="password"
            name="password"
            autoComplete="current-password"
            placeholder={t('password', '密码')}
            aria-label={t('password', '密码')}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            disabled={busy}
            className={inputCls}
          />
          <Turnstile key={tsNonce} onToken={setToken} />
          {err && (
            <p role="alert" className="m-0 text-sm text-danger">
              {err}
            </p>
          )}
          <Button type="submit" block loading={busy} disabled={!account.trim() || !password || busy}>
            {busy ? `${t('submiting', '提交中')}...` : t('login', '登录')}
          </Button>
        </div>

        {/* 底部链接行：找回密码 / 回前台首页（忘记口令时仍有出口） */}
        <div className="mt-4 flex items-center justify-between text-sm">
          <Link to="/resetpw" className="text-brand hover:underline">
            {t('forgot_pw', '忘记密码')}
          </Link>
          <Link to="/" className="text-muted hover:text-brand hover:underline">
            {t('front_index_page', '前台首页')}
          </Link>
        </div>
      </form>
    </GateScreen>
  );
}

/** 已登录但非管理员（或其它禁止入后台的态）：不渲染骨架，只一张无权限卡 */
export function AdminGateNotice({ title, message }: { title: string; message: string }) {
  const t = useAdminT();
  return (
    <GateScreen>
      <div className={cx('w-full max-w-[420px] rounded-[8px] bg-surface px-6 py-8 text-center shadow-adm-card')}>
        <Icon name="warning_circle" className="mx-auto size-9 text-warning" />
        <h1 className="m-0 mt-3 text-[17px] font-medium leading-normal text-ink">{title}</h1>
        <p className="m-0 mt-2 text-sm leading-6 text-muted">{message}</p>
        <LinkButton to="/" variant="default" className="mt-4">
          {t('front_index_page', '前台首页')}
        </LinkButton>
      </div>
    </GateScreen>
  );
}
