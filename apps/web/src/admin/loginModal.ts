/**
 * 后台二次验证/重验态的全局开关（与组件分离存放：ui.tsx 的 ErrorState、AdminLoginModal、
 * AdminLayout 都要用它，拆开可避免共享控件 ↔ 弹窗组件 ↔ 布局的循环依赖）。
 *
 * 两个入口：
 *  - open：各页 ErrorState 的「重新验证」按钮显式唤起（可关闭的弹窗）；
 *  - reauth：api 层撞上后台守卫 403（NO_PERMISSION）时自动进入的强制重验态——
 *    AdminLayout 据此不渲染后台骨架（侧栏/顶栏/内容），整屏只挂不可关闭的登录弹窗，
 *    重验成功后解除并原地恢复。
 * 守卫通知的注册与清零都跟着 AdminLayout 的挂载周期走（见 AdminLayout 的 effect），
 * 离开后台区后未落定的 403 响应不会再改动这里的状态。
 */
import { create } from 'zustand';

interface AdminLoginModalState {
  /** 可关闭的二次验证弹窗可见性（ErrorState 的「重新验证」按钮唤起） */
  open: boolean;
  /** 强制重验态：admin_at 已被守卫判定失效，后台骨架让位、登录弹窗自动弹出且不可关闭 */
  reauth: boolean;
  show: () => void;
  hide: () => void;
  /** 守卫 403 → 进入强制重验态（后台骨架隐藏 + 登录弹窗自动弹出） */
  requireReauth: () => void;
  /** 重验成功/重新登录/离开后台 → 退出强制重验态并收起弹窗 */
  clearReauth: () => void;
}

export const useAdminLoginModal = create<AdminLoginModalState>((set) => ({
  open: false,
  reauth: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
  requireReauth: () => set({ reauth: true }),
  clearReauth: () => set({ reauth: false, open: false }),
}));
