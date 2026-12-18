/**
 * 编辑器工具栏下拉菜单（纯展示组件）：
 *  - 触发按钮沿用 Composer 扁平按钮样式，带 chevron_down 指示；
 *  - 点外部 / Esc 关闭；菜单项点击后由调用方决定是否关闭。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { cx } from './ui';

/** 工具栏按钮统一样式（无边框扁平灰字，hover 变蓝，激活态蓝底浅蓝胶囊） */
export const toolbarBtn =
  'rounded-[4px] px-2 py-1 text-xs text-muted-foreground outline-none transition-colors hover:text-brand disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring/30';

export const toolbarActive = 'bg-[rgba(41,151,247,0.1)] text-brand';

interface ToolbarMenuProps {
  label: string;
  title?: string;
  active?: boolean;
  disabled?: boolean;
  widthClass?: string;
  /** 菜单与触发器的对齐方向（靠右的工具栏项用 right 防溢出） */
  align?: 'left' | 'right';
  children: (close: () => void) => ReactNode;
}

export function ToolbarMenu({
  label,
  title,
  active = false,
  disabled = false,
  widthClass = 'w-36',
  align = 'left',
  children,
}: ToolbarMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const close = () => setOpen(false);

  return (
    <div ref={ref} className="relative inline-flex">
      <button
        type="button"
        className={cx(toolbarBtn, 'inline-flex items-center gap-0.5', active && toolbarActive)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title ?? label}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
        <Icon name="chevron_down" className="size-3" />
      </button>
      {open && (
        <div
          className={cx(
            'absolute top-[calc(100%+4px)] z-[1200] rounded-md border border-zh-line bg-card p-1 shadow-[0_3px_15px_rgba(90,97,105,0.1),0_2px_3px_rgba(90,97,105,0.2)]',
            widthClass,
            align === 'right' ? 'right-0' : 'left-0',
          )}
          role="menu"
          aria-label={title ?? label}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}

interface MenuItemProps {
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}

export function MenuItem({ active = false, onClick, children }: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={active}
      className={cx(
        'flex w-full items-center justify-between gap-2 rounded-[4px] px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent',
        active ? 'font-semibold text-brand' : 'text-foreground',
      )}
      onClick={onClick}
    >
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {active && <Icon name="check" className="size-3.5 shrink-0" />}
    </button>
  );
}

/** 工具栏分组竖线 */
export function ToolbarSep() {
  return <span className="mx-0.5 h-4 w-px shrink-0 self-center bg-zh-line" aria-hidden="true" />;
}
