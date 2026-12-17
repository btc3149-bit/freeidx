import { useMemo, type MouseEvent } from 'react';
import { enhancePostHtml } from '../lib/post-html';

/**
 * 帖子正文 HTML 渲染器：统一走 enhancePostHtml（附件图降级到缩略图/中图），
 * 点击带 data-full 的图片时新标签页打开原图（不占首屏带宽）。
 * 传入的 onClick 继续生效（如首帖付费块的委托点击）；已 preventDefault 则不再处理图片。
 */
export function PostHtml({
  html,
  className,
  id,
  onClick,
}: {
  html: string;
  className?: string;
  id?: string;
  onClick?: (e: MouseEvent<HTMLDivElement>) => void;
}) {
  const enhanced = useMemo(() => enhancePostHtml(html), [html]);
  const handleClick = (e: MouseEvent<HTMLDivElement>): void => {
    onClick?.(e);
    if (e.defaultPrevented) return;
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const img = target.closest('img[data-full]') as HTMLElement | null;
    if (!img || img.closest('a')) return;
    const full = img.dataset.full;
    if (!full) return;
    e.preventDefault();
    window.open(full, '_blank', 'noopener,noreferrer');
  };
  return <div id={id} className={className} onClick={handleClick} dangerouslySetInnerHTML={{ __html: enhanced }} />;
}
