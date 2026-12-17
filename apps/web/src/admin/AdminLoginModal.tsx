/**
 * 后台二次验证弹窗：由整页 /admin/login 锁屏版式改为**弹出登录框**（现代扁平风）。
 * 背景：admin_at 与前台会话是两枚 Cookie，前台登录着但 admin_at 过期（1h 闲置/改密吊销）时，
 * 后台请求被守卫 403 NO_PERMISSION → api 层（lib/api 的 onAdminGuardDenied）立刻把后台切到
 * **强制重验态**（loginModal 的 reauth）：AdminLayout 撤掉整个后台骨架（侧栏/顶栏/页面内容），
 * 整屏只自动弹出本弹窗且不可关闭；重验成功后解除并失效全量 react-query 缓存，
 * 当前后台页带着新 admin_at 原地恢复。各页 ErrorState 的「重新验证」按钮走的是同组件的
 * 可关闭模式（open）。
 * 提交口径：明文不出前端，服务端拿到 32 位 md5 预哈希；成功后关闭弹窗并
 * 失效全量 react-query 缓存，让当前后台页立即重取数据（原地恢复，无跳转）。
 * 弹窗版式沿用 ConfirmModal 的遮罩口径（bg-black/50 + Esc/点遮罩关闭 + 锁滚动），
 * 内容保留原锁屏页的「头像 + {username}，您好！」身份确认语境。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { Code, md5Hex } from '@freeidx/shared';
import { ApiError } from '../lib/api';
import { queryClient } from '../lib/query-client';
import { useAuth } from '../store/auth';
import { postAdminToken } from './api';
import { useAdminT } from './t';
import { Avatar } from '../components/Avatar';
import { Icon } from '../components/icons';
import { Button, cx, inputCls } from './ui';
import { useAdminLoginModal } from './loginModal';

/**
 * @param onResolved 强制重验态下重验成功时回调（AdminLayout 用它把会话探针记为已通过，
 *                   解除重验态后直接恢复后台骨架，不重走探针）
 */
export function AdminLoginModal({ onResolved }: { onResolved?: () => void } = {}) {
  const t = useAdminT();
  const me = useAuth((s) => s.me);
  const open = useAdminLoginModal((s) => s.open);
  /** 守卫已判定 admin_at 失效（强制重验态）：不可关闭，成功后解除并恢复后台骨架 */
  const forced = useAdminLoginModal((s) => s.reauth);
  const hide = useAdminLoginModal((s) => s.hide);
  const clearReauth = useAdminLoginModal((s) => s.clearReauth);

  const [password, setPassword] = useState('');
  const [state, setState] = useState<'idle' | 'loading' | 'ok'>('idle');
  /** 成功后延迟收起的定时器句柄：关闭/卸载必须清掉，否则弹窗已关仍会触发全量 invalidateQueries */
  const timerRef = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );
  const [error, setError] = useState('');

  /** 可见 = 显式唤起（可关闭）或强制重验（不可关闭） */
  const visible = open || forced;
  const dismissible = !forced && state === 'idle';
  const dismiss = () => {
    if (!dismissible) return;
    hide();
  };

  /* 打开期间：锁滚动 + Esc 关闭（强制重验/提交中/成功落定前不响应，防中途打断） */
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      // 强制重验不可关闭；提交中/成功落定前也不响应 Esc，等价于 dismiss() 的守卫
      if (e.key === 'Escape' && dismissible) hide();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [visible, dismissible, hide]);

  /* 关闭即复位表单，下次打开是干净的输入态 */
  useEffect(() => {
    if (!visible) {
      setPassword('');
      setState('idle');
      setError('');
    }
  }, [visible]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (state !== 'idle') return;
    setState('loading');
    setError('');
    try {
      // 与前台登录同口径：明文不出前端，服务端拿到的是 32 位 md5 预哈希
      await postAdminToken(md5Hex(password));
      setState('ok');
      setPassword('');
      // 成功：短暂展示「登录成功」后收起弹窗，失效全量查询让当前页带着新 admin_at 重取。
      // 强制重验态下同时解除重验态并通知 AdminLayout 记为已确认有效——随即恢复后台骨架并重挂当前页。
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (forced) {
          clearReauth();
          onResolved?.();
        } else {
          hide();
        }
        void queryClient.invalidateQueries();
      }, 800);
    } catch (ex) {
      setState('idle');
      setError(ex instanceof ApiError || ex instanceof Error ? ex.message : String(ex));
      // 复核期间被降组/吊销（服务端 403 NO_PERMISSION）：重拉 bootstrap 同步前台会话，
      // 闸门随即改显无权限卡，而不是把人困在重验框里反复失败
      if (ex instanceof ApiError && ex.status === 403 && ex.code === Code.NO_PERMISSION) void useAuth.getState().load(true);
    }
  };

  if (!visible) return null;
  return (
    <div
      className="fixed inset-0 z-[1050] flex items-center justify-center bg-black/50 p-4 transition-opacity duration-150"
      onClick={dismiss}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-login-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[360px] rounded-[8px] bg-surface px-6 py-7 text-center shadow-[0_12px_32px_rgba(0,0,0,.18)]"
      >
        {/* 标题行：原锁屏 logo 文案（35px light）收进弹窗后缩为 15px medium，与 ConfirmModal 标题同口径；
            强制重验态无关闭钮（必须完成复核，不能关掉弹窗回到后台） */}
        <div className="flex items-center justify-between">
          <span />
          <h5 id="admin-login-modal-title" className="m-0 text-[15px] font-medium leading-[1.5]">
            {t('admin_login', '管理登陆')}
          </h5>
          {forced ? (
            <span />
          ) : (
            <button
              type="button"
              onClick={dismiss}
              className="-mr-2 cursor-pointer border-0 bg-transparent p-2 text-muted hover:text-ink"
              aria-label={t('close', '关闭')}
            >
              <Icon name="close" />
            </button>
          )}
        </div>

        {me ? (
          <>
            {/* 身份确认：原锁屏页的「头像 + {username}，您好！」语境（头像 64px 圆形居中） */}
            <div className="mt-4 flex justify-center">
              <Avatar uid={me.uid} avatar={me.avatar} username={me.username} dim="64px" />
            </div>
            <div className="mt-2 text-sm font-semibold">
              {me.username}，{t('admin_login_hello', '您好！')}
            </div>

            <form className="mt-4 flex gap-2" onSubmit={(e) => void submit(e)}>
              <input
                type="password"
                name="password"
                autoFocus
                placeholder="password"
                aria-label={t('password', '密码')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={state !== 'idle'}
                className={cx(inputCls, 'border-none bg-canvas')}
              />
              <Button type="submit" loading={state === 'loading'} disabled={state !== 'idle'} className="shrink-0">
                {state === 'loading'
                  ? `${t('submiting', '提交中')}...`
                  : state === 'ok'
                    ? t('login_success', '登录成功')
                    : t('login', '登录')}
              </Button>
            </form>

            <div className={cx('mt-3 text-sm', error ? 'text-danger' : 'text-muted')}>
              {error || t('for_safe_input_password_again', '为了您的安全，请再次输入账户密码')}
            </div>
          </>
        ) : (
          <>
            {/* 无前台会话：重验无从谈起（admin_at 由前台会话换发），给出前台登录入口 */}
            <div className="mt-4 text-sm text-muted">{t('please_login', '请登录')}</div>
            <Link
              to="/login"
              onClick={hide}
              className="mt-4 inline-flex w-full items-center justify-center rounded-[6px] border border-transparent bg-brand px-3 py-[.375rem] text-base text-white hover:bg-brand-hover"
            >
              {t('login', '登录')}
            </Link>
          </>
        )}

        {/* 强制重验态：弹窗不可关闭但仍留一个出口（后台令牌已失效，回前台需重新登录后才能再进来） */}
        {forced && (
          <div className="mt-4 text-sm">
            <Link to="/" className="text-muted hover:text-brand hover:underline">
              {t('front_index_page', '前台首页')}
            </Link>
          </div>
        )}
      </div>
    </div>
  );
}
