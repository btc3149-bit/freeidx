/**
 * 附件类型判定（前后端共用）。
 *
 * 帖子详情里的 `attaches` 仍下发全部附件（接口语义不变），前台「附件列表」只展示
 * 需要下载的文件（压缩包、exe、文档等）——图片/视频附件已经在正文内联展示，
 * 再列一遍既重复又白占一大块纵向空间，故统一由 `listableAttaches` 过滤。
 */
import type { AttachItem } from './api-types';

/** 图片扩展名（含上传白名单之外但常见的图片格式） */
const IMAGE_EXTS = new Set([
  'gif',
  'jpg',
  'jpeg',
  'png',
  'bmp',
  'webp',
  'avif',
  'svg',
  'ico',
  'tif',
  'tiff',
  'heic',
  'heif',
]);

/** 视频扩展名（wav/wma 属音频，不在此列：它们无法内联播放，仍需下载列表入口） */
const VIDEO_EXTS = new Set([
  'mp4',
  'm4v',
  'mov',
  'mkv',
  'webm',
  'avi',
  'wmv',
  'flv',
  'rm',
  'rmvb',
  'av',
  'mpg',
  'mpeg',
  '3gp',
  'ogv',
  'm2ts',
  'vob',
  'asf',
  'f4v',
]);

/** 最后一段扩展名（小写；无扩展名返回空串） */
export function attachExt(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  return name.slice(dot + 1).toLowerCase();
}

/** 是否图片/视频类附件：服务端 isimage 标记 或 原始文件名扩展名命中 */
export function isMediaAttach(a: Pick<AttachItem, 'orgfilename' | 'isimage'>): boolean {
  if (Number(a.isimage) > 0) return true;
  const ext = attachExt(a.orgfilename ?? '');
  return IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext);
}

/** 附件列表中需要展示的条目：过滤掉图片/视频附件，只留下压缩包、exe 等文件 */
export function listableAttaches<T extends Pick<AttachItem, 'orgfilename' | 'isimage'>>(attaches: T[] | undefined): T[] {
  return (attaches ?? []).filter((a) => !isMediaAttach(a));
}
