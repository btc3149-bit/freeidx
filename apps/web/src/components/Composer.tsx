/**
 * 富文本编辑器（T2-10）：TipTap 产出 HTML（doctype=0，服务端写时定稿 sanitize）。
 * 工具栏：撤销/重做/本地编辑历史、格式（正文/标题1-6）、粗体/斜体、文字颜色/背景色、其他（删除线/下划线/清除格式）、
 *         列表/对齐/水平线/块引用/代码（行内与代码块）/链接、图片上传（POST /api/attachments → 插 <img>，
 *         aid 计入 attachAids）/附件/插入视频（B 站 / YouTube / Vimeo / 优酷，落成可播放 iframe，见 VideoEmbed.ts）/表情。
 * 引用回复：父级传 quoted 摘要展示，提交时自行带 quotepid。
 * turnstile=1 时在提交按钮上方挂人机验证挂件（发帖/回帖用）；token 一次性，提交后一律重挂换发。
 */
import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Image as TiptapImage } from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { toVideoEmbed } from '@freeidx/shared';
import { deleteAttachment, uploadAttachment } from '../lib/api';
import { apiErrorMessage } from '../lib/errors';
import { fileToImageDerivatives } from '../lib/image';
import { useT } from '../lib/i18n';
import { Turnstile, turnstileDisabled } from './Turnstile';
import { VideoEmbed } from './VideoEmbed';
import { Icon } from './icons';
import { Button, cx } from './ui';
import { MenuItem, ToolbarMenu, ToolbarSep, toolbarActive, toolbarBtn as btn } from './EditorToolbar';
import {
  BACKGROUND_COLORS,
  BackgroundColor,
  TEXT_COLORS,
  TextAlign,
  TextColor,
  setTextAlignment,
  toColorInputValue,
  type TextAlignment,
} from './editor-extensions';

export interface ComposerChange {
  html: string;
  attachAids: number[];
}
/** 提交载荷：发帖/回帖挂了人机验证时带上一次性 token（token 300s 过期且 siteverify 一次即消耗） */
export interface ComposerSubmit extends ComposerChange {
  turnstileToken: string;
}
export interface QuotedSummary {
  pid: number;
  username: string;
  snippet: string;
}
interface UploadItem {
  aid: number;
  name: string;
  isImage: boolean;
  /** 站内预览地址（图片才有）：移除附件时据此把正文里对应的 <img> 一并摘掉 */
  url?: string;
}

/** 表情总数（emoicon 1..126，共 126 张） */
const EMOJI_COUNT = 126;

interface ComposerProps {
  initialHtml?: string;
  quoted?: QuotedSummary | null;
  placeholder?: string;
  submitLabel?: string;
  busy?: boolean;
  /** 发帖/回帖挂 Turnstile；编辑已有内容不挂 */
  turnstile?: boolean;
  /** 收费帖组（allowsell）：工具栏出现「插入付费内容」按钮 */
  allowSell?: boolean;
  /** 正文区高度类（默认 min-h-[8rem]；发帖页传固定高，把编辑区拉长到 700px 并在内部滚动） */
  editorHeightClass?: string;
  /** 隐藏底部提交栏（发帖页把「发表主题」并入内容语言行，右对齐显示） */
  hideSubmitBar?: boolean;
  /** 隐藏提交栏时的外部入口：页面按钮调用该 ref 即触发内部 submit（空正文 / 人机验证校验保持一致） */
  submitRef?: MutableRefObject<(() => void) | null>;
  onChange?: (c: ComposerChange) => void;
  onSubmit?: (c: ComposerSubmit) => void | Promise<unknown>;
  onCancel?: () => void;
}

/**
 * 剪贴板/拖拽里的图片**文件**（截图、本地文件、从网页或聊天软件复制的图片）：
 * 命中即由前端先传到 R2，再把站内地址插进正文。
 *
 * 为什么不因「带 text/html」就整段让路（原实现如此）：Chrome 复制网页图片时同时给出 HTML 与文件，
 * 一旦让路，ProseMirror 会把 HTML 里的原始 src 直接插进正文——那些 src 常见是 `blob:`（本页内存）、
 * `data:`（内联字节）或 `file:`（本机磁盘），在编辑器里能显示，但**服务端拿不到字节、读者浏览器也打不开**：
 * 写时定稿的 img_url 白名单会把它们置成空 src，发出去就是一张 alt 裂图。
 * 没有图片文件的「网页内容」粘贴（纯文字/图文混排）仍走默认粘贴，正文文字不会被吞掉。
 */
function imageFilesOf(dt: DataTransfer | null): File[] {
  if (!dt) return [];
  const out: File[] = [];
  const push = (f: File | null) => {
    if (!f || !/^image\//i.test(f.type)) return;
    if (out.some((x) => x.name === f.name && x.size === f.size)) return;
    out.push(f);
  };
  for (const f of Array.from(dt.files ?? [])) push(f);
  if (!out.length) for (const it of Array.from(dt.items ?? [])) if (it.kind === 'file') push(it.getAsFile());
  return out;
}

/** 只在本页/本机有效的图片地址：blob:（内存 blob）、file:（本地磁盘）、data:（内联字节） */
const LOCAL_ONLY_SRC = /^(?:blob:|file:|data:)/i;

/** 正文里是否存在本地临时图片（快速判据，只用来省一次文档遍历；命中后再逐节点判定） */
const HAS_LOCAL_SRC = /src\s*=\s*["']?(?:blob|file|data):/i;

interface LocalImage {
  /** 图片节点在正文里的位置（setNodeMarkup / delete 用） */
  pos: number;
  src: string;
}

/** 找正文里第一个本地临时图片节点（blob:/data:/file:） */
function findLocalImage(editor: Editor): LocalImage | null {
  let hit: LocalImage | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (hit) return false;
    if (node.type.name !== 'image') return;
    const src = String(node.attrs.src ?? '');
    if (!LOCAL_ONLY_SRC.test(src)) return;
    hit = { pos, src };
    return false;
  });
  return hit;
}

/**
 * 本地临时图片 → File（供 /api/attachments 上传）。
 * `file:` 浏览器禁止页面读取字节，一律返回 null（调用方走删除分支）。
 */
async function localImageFile(src: string): Promise<File | null> {
  if (/^file:/i.test(src)) return null;
  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!blob.size || !/^image\//i.test(blob.type)) return null;
    const ext = (blob.type.split('/')[1] ?? 'png').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'png';
    return new File([blob], `image.${ext}`, { type: blob.type });
  } catch {
    return null;
  }
}

/** 摘掉正文里的某个图片节点（按位置） */
function dropImageNode(editor: Editor, pos: number): void {
  editor
    .chain()
    .command(({ tr, state }) => {
      const node = state.doc.nodeAt(pos);
      if (!node || node.type.name !== 'image') return false;
      tr.delete(pos, pos + node.nodeSize);
      return true;
    })
    .run();
}

/** 摘掉正文里所有 src 命中的图片节点（倒序删除，避免前面节点位移影响后面的位置） */
function dropImagesBySrc(editor: Editor, src: string): void {
  const hits: number[] = [];
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'image' && String(node.attrs.src ?? '') === src) hits.push(pos);
  });
  if (!hits.length) return;
  editor
    .chain()
    .command(({ tr, state }) => {
      for (const pos of [...hits].reverse()) {
        const node = state.doc.nodeAt(pos);
        if (node && node.type.name === 'image' && String(node.attrs.src ?? '') === src) tr.delete(pos, pos + node.nodeSize);
      }
      return true;
    })
    .run();
}

/* 编辑历史（本地快照，仅当前编辑器实例；用于「历史」下拉回滚） */
interface HistoryEntry {
  id: number;
  html: string;
  at: number;
}
const HISTORY_LIMIT = 30;
const HISTORY_DEBOUNCE_MS = 600;

/** 历史条目摘要：去标签后的纯文本（够短，只作时间线提示） */
function historySnippet(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 32);
}

/** 历史条目的时间展示（本地时区 HH:MM:SS） */
function formatHistoryTime(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** 对齐项（按钮文案 key 与值一一对应；与 editor-extensions 的枚举同序） */
const ALIGN_ITEMS: ReadonlyArray<readonly [TextAlignment, 'editor_align_left' | 'editor_align_center' | 'editor_align_right' | 'editor_align_justify']> = [
  ['left', 'editor_align_left'],
  ['center', 'editor_align_center'],
  ['right', 'editor_align_right'],
  ['justify', 'editor_align_justify'],
];

/** 工具栏初始/不可用态（useEditorState 选择器在编辑器未就绪时返回同一引用，避免无谓重渲染） */
const EMPTY_TOOLBAR_STATE = {
  canUndo: false,
  canRedo: false,
  bold: false,
  italic: false,
  code: false,
  codeBlock: false,
  link: false,
  blockquote: false,
  strike: false,
  underline: false,
  bulletList: false,
  orderedList: false,
  headingLevel: 0,
  color: '',
  backgroundColor: '',
  align: 'left',
};

export function Composer(props: ComposerProps) {
  const t = useT();
  const {
    initialHtml = '',
    quoted,
    placeholder = t('body_placeholder'),
    submitLabel = t('publish_btn'),
    busy,
    turnstile = false,
    allowSell = false,
    editorHeightClass = 'min-h-[8rem]',
    hideSubmitBar = false,
    submitRef,
    onChange,
    onSubmit,
    onCancel,
  } = props;

  const attachRef = useRef<UploadItem[]>([]);
  const [attach, setAttach] = useState<UploadItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [tsToken, setTsToken] = useState('');
  const [tsNonce, setTsNonce] = useState(0);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [historyList, setHistoryList] = useState<HistoryEntry[]>([]);
  const historyRef = useRef<HistoryEntry[]>([]);
  const historyTimerRef = useRef<number | null>(null);
  const historyIdRef = useRef(0);
  /** 历史回滚触发的 setContent(onUpdate) 不应再登记为一条新历史 */
  const restoringHistoryRef = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const fileRef = useRef<HTMLInputElement>(null);
  const rawRef = useRef<HTMLInputElement>(null);
  /* editorProps 只在实例创建时读取一次，闭包里拿到的会是首帧的 onPickImage（editor 仍为 null）。
     用 ref 转发每次渲染的最新实现，避免粘贴/拖入落空。 */
  const pasteImagesRef = useRef<(files: File[]) => void>(() => undefined);

  const recordHistoryNow = (html: string) => {
    const prev = historyRef.current;
    const last = prev[prev.length - 1];
    if (last && last.html === html) return;
    const next = [...prev, { id: ++historyIdRef.current, html, at: Date.now() }].slice(-HISTORY_LIMIT);
    historyRef.current = next;
    setHistoryList(next);
  };
  /** 连续输入合并成一条（停顿 600ms 后落快照），避免每敲一个字都塞一条历史 */
  const recordHistorySoon = (html: string) => {
    if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = null;
      recordHistoryNow(html);
    }, HISTORY_DEBOUNCE_MS);
  };

  const emit = (editor: Editor | null, list: UploadItem[]) => {
    // 已销毁的编辑器（StrictMode 双挂载/切换编辑对象时的旧实例）读取 state 会抛 null.cached，
    // 抛错还会把提交/上传链路一起打断——统一按空内容跳过。
    if (editor && editor.isDestroyed) return;
    onChangeRef.current?.({ html: editor ? editor.getHTML() : '', attachAids: list.map((a) => a.aid) });
  };

  /** 提交防重入锁：双击 / 连续点击在 React 重渲染禁用按钮之前就会再次进入 submit，
   *  同步置锁挡住第二次调用，否则同一份表单会并发发出两次发帖/编辑请求。 */
  const submittingRef = useRef(false);

  /** 防重入：本函数的替换/删除会触发 onUpdate，不能让它自己再调一遍 */
  const fixingLocalRef = useRef(false);

  /**
   * 把正文里的**本地临时图片**（blob:/data:/file:）换成站内附件地址；读不到字节的直接摘掉。
   *
   * 为什么必须有这一步：这类地址只在粘贴发生的那一页有效（blob 是本页内存、file 是本机磁盘），
   * 服务端拿不到字节、读者浏览器也打不开——写时定稿的 img_url 白名单会把 src 置空，
   * 发出去就是「一张 alt=image.png 的裂图」，正是「编辑时看得见、发帖后不显示」。
   * 触发场景：从网页/聊天软件复制图片（剪贴板同时给 HTML 与文件）、以及带 blob: 图的旧草稿。
   */
  const fixLocalImages = async (ed: Editor) => {
    if (fixingLocalRef.current) return;
    if (!ed || ed.isDestroyed) return;
    if (!HAS_LOCAL_SRC.test(ed.getHTML())) return;
    fixingLocalRef.current = true;
    // 转存期间禁掉提交：否则正文还带着 blob: 就能发出去（结果又是裂图）
    setUploading(true);
    try {
      for (let guard = 0; guard < 20; guard++) {
        if (ed.isDestroyed) break;
        const hit = findLocalImage(ed);
        if (!hit) break;
        const file = await localImageFile(hit.src);
        if (!file) {
          // blob 已失效 / file: 读不到字节：留着必定裂图，直接摘掉
          dropImageNode(ed, hit.pos);
          continue;
        }
        try {
          const { w, h, thumb, medium } = await fileToImageDerivatives(file);
          const r = await uploadAttachment(file, { isImage: true, width: w, height: h, thumb, medium });
          if (ed.isDestroyed) break;
          ed.chain()
            .command(({ tr, state }) => {
              const node = state.doc.nodeAt(hit.pos);
              if (!node || node.type.name !== 'image' || String(node.attrs.src ?? '') !== hit.src) return false;
              tr.setNodeMarkup(hit.pos, undefined, { ...node.attrs, src: r.url, alt: r.orgfilename });
              return true;
            })
            .run();
          const next = [...attachRef.current, { aid: r.aid, name: r.orgfilename, isImage: true, url: r.url }];
          attachRef.current = next;
          setAttach(next);
          setError('');
        } catch (e) {
          // 上传失败：图片仍是本地地址，继续留着只会裂图
          setError(apiErrorMessage(e, t('image_upload_failed')));
          if (!ed.isDestroyed) dropImageNode(ed, hit.pos);
        }
      }
    } finally {
      fixingLocalRef.current = false;
      setUploading(false);
    }
  };

  /**
   * TipTap 的 `content` 只在挂载时读取一次：同一实例被复用到另一篇帖子（编辑态跨 tid 切换、
   * 服务端刷新了 op.message）时，编辑器会继续显示旧内容，提交时把旧正文写到新 pid 上。
   * 这里监听 initialHtml 变化显式 setContent（emitUpdate:false 防止回调污染父级状态）。
   */
  const appliedHtmlRef = useRef(initialHtml);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
      /* 工具栏扩展：文字颜色 / 背景色 / 段落对齐（输出 style 属性，服务端白名单放行） */
      TextColor,
      BackgroundColor,
      TextAlign,
      TiptapImage,
      VideoEmbed.configure({ removeLabel: t('video_remove') }),
      Placeholder.configure({ placeholder }),
    ],
    content: initialHtml,
    editorProps: {
      attributes: {
        class: `${editorHeightClass} px-3 py-2 text-sm leading-6 text-foreground focus:outline-none break-words post-body`,
      },
      // 粘贴/拖入图片文件（截图、拷自其它应用）→ 直接上传 R2 并插入站内地址；顺序上传保证图片次序
      handlePaste: (_view, event) => {
        const files = imageFilesOf(event.clipboardData);
        if (!files.length) return false;
        event.preventDefault();
        pasteImagesRef.current(files);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = imageFilesOf(event.dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        pasteImagesRef.current(files);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => {
      appliedHtmlRef.current = e.getHTML();
      emit(e, attachRef.current);
      // 兜住所有落进正文的本地临时图片（HTML 粘贴 / 拖拽 / 旧草稿恢复），见 fixLocalImages 注释
      void fixLocalImages(e);
      if (!restoringHistoryRef.current) recordHistorySoon(e.getHTML());
    },
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (initialHtml !== appliedHtmlRef.current) {
      appliedHtmlRef.current = initialHtml;
      editor.commands.setContent(initialHtml, { emitUpdate: false });
    }
    // 初始正文/恢复的草稿作为第一条历史快照（重复内容由 recordHistoryNow 去重）
    recordHistoryNow(editor.getHTML());
    // 恢复的草稿/服务端正文里可能残留 blob:/data: 图片：挂载即洗一遍（emitUpdate:false 不触发 onUpdate）
    void fixLocalImages(editor);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 editor/initialHtml 变化时跑，fixLocalImages 每次渲染都是新函数
  }, [editor, initialHtml]);

  useEffect(
    () => () => {
      if (historyTimerRef.current !== null) window.clearTimeout(historyTimerRef.current);
    },
    [],
  );

  /* 工具栏状态：选区/事务变化时自动刷新（TipTap v3 默认不因每个事务重渲染组件） */
  const toolbarState = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e || e.isDestroyed) return EMPTY_TOOLBAR_STATE;
      const headingLevel = ([1, 2, 3, 4, 5, 6] as const).find((level) => e.isActive('heading', { level })) ?? 0;
      return {
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        code: e.isActive('code'),
        codeBlock: e.isActive('codeBlock'),
        link: e.isActive('link'),
        blockquote: e.isActive('blockquote'),
        strike: e.isActive('strike'),
        underline: e.isActive('underline'),
        bulletList: e.isActive('bulletList'),
        orderedList: e.isActive('orderedList'),
        headingLevel,
        color: String(e.getAttributes('textColor').color ?? ''),
        backgroundColor: String(e.getAttributes('backgroundColor').backgroundColor ?? ''),
        align: String(e.getAttributes('heading').textAlign || e.getAttributes('paragraph').textAlign || 'left'),
      };
    },
  });

  const restoreHistory = (entry: HistoryEntry) => {
    if (!editor || editor.isDestroyed) return;
    if (entry.html === editor.getHTML()) return;
    if (historyTimerRef.current !== null) {
      window.clearTimeout(historyTimerRef.current);
      historyTimerRef.current = null;
    }
    restoringHistoryRef.current = true;
    try {
      editor.commands.setContent(entry.html, { emitUpdate: true });
    } finally {
      restoringHistoryRef.current = false;
    }
  };
  const applyTextColor = (color: string) => {
    if (!editor) return;
    if (color) editor.chain().focus().setMark('textColor', { color }).run();
    else editor.chain().focus().unsetMark('textColor').run();
  };
  const applyBackgroundColor = (color: string) => {
    if (!editor) return;
    if (color) editor.chain().focus().setMark('backgroundColor', { backgroundColor: color }).run();
    else editor.chain().focus().unsetMark('backgroundColor').run();
  };
  const applyAlign = (alignment: TextAlignment) => {
    if (!editor) return;
    setTextAlignment(editor, alignment);
  };

  const insertLink = () => {
    if (!editor) return;
    if (editor.isActive('link')) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const url = window.prompt(t('enter_link_url'), 'https://')?.trim();
    if (!url) return;
    // 协议白名单：只接受 http(s) 与站内绝对路径，阻断 javascript:/data: 等可执行伪协议
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) return;
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
    emit(editor, attachRef.current);
  };

  /** 插入视频：分享链接 → 平台播放器 iframe（白名单与写时定稿共用 isVideoEmbedSrc） */
  const insertVideo = () => {
    if (!editor) return;
    const raw = window.prompt(t('enter_video_url'), 'https://')?.trim();
    if (!raw) return;
    const v = toVideoEmbed(raw);
    if (!v) {
      setError(t('unsupported_video_url'));
      return;
    }
    setError('');
    editor.chain().focus().insertContent({ type: 'videoEmbed', attrs: { ...v } }).run();
    emit(editor, attachRef.current);
  };

  const onPickImage = async (file: File | undefined) => {
    if (!file || !editor || editor.isDestroyed) return;
    setUploading(true);
    setError('');
    try {
      /* 一次解码同时生成尺寸与缩略图/中图：派生图失败返回 null，上传照常（回退链兜底） */
      const { w, h, thumb, medium } = await fileToImageDerivatives(file);
      const r = await uploadAttachment(file, { isImage: true, width: w, height: h, thumb, medium });
      if (editor.isDestroyed) return;
      editor.chain().focus().setImage({ src: r.url, alt: r.orgfilename }).run();
      const next = [...attachRef.current, { aid: r.aid, name: r.orgfilename, isImage: true, url: r.url }];
      attachRef.current = next;
      setAttach(next);
      emit(editor, next);
    } catch (e) {
      setError(apiErrorMessage(e, t('image_upload_failed')));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };
  // 每次渲染刷新粘贴/拖入的上传实现（editorProps 闭包只持有 ref，见上方说明）
  pasteImagesRef.current = (files) => {
    void (async () => {
      for (const f of files) await onPickImage(f);
    })();
  };

  /** 任意类型附件（§9 白名单由服务端把关，名单外自动改名 `_ext`）：仅入 attachAids，不插正文 */
  const onPickFile = async (file: File | undefined) => {
    if (!file || !editor || editor.isDestroyed) return;
    setUploading(true);
    setError('');
    try {
      const r = await uploadAttachment(file, { isImage: false });
      const next = [...attachRef.current, { aid: r.aid, name: r.orgfilename, isImage: false }];
      attachRef.current = next;
      setAttach(next);
      emit(editor, next);
    } catch (e) {
      setError(apiErrorMessage(e, t('attach_upload_failed')));
    } finally {
      setUploading(false);
      if (rawRef.current) rawRef.current.value = '';
    }
  };

  const removeAttach = (aid: number) => {
    // 尽力而为地立即回收暂存附件（R2 对象 + 行；仅 status=0 可删）；失败静默——attachGc 24h 兜底，不阻断前端移除
    void deleteAttachment(aid).catch(() => undefined);
    const gone = attachRef.current.find((a) => a.aid === aid);
    const next = attachRef.current.filter((a) => a.aid !== aid);
    attachRef.current = next;
    setAttach(next);
    /* 图片附件被移除后，正文里指向它的 <img> 也必须一起摘掉：
       否则提交出去的正文会带着一个已删除的 aid —— 编辑时看得见，发帖后必然裂图。 */
    if (gone?.url && editor) dropImagesBySrc(editor, gone.url);
    emit(editor, next);
  };

  const submit = async () => {
    if (!editor || editor.isDestroyed || submittingRef.current) return;
    // 图片仍在上传（本地图转存/附件上传）时正文还可能是临时地址，先挡住提交
    if (uploading) {
      setError(t('uploading_dots'));
      return;
    }
    const html = editor.getHTML();
    const text = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
    // 纯视频帖（正文只有一个播放器）也算有内容，不能被「请输入内容」拦下
    const hasVideo = /<iframe[^>]*\bsrc="[^"]+"/i.test(html);
    if (!text && !hasVideo) {
      setError(t('please_input_message'));
      return;
    }
    // 挂件在场却没 token（未加载/已过期）⇒ 与服务端口径一致地拦下，省一次必然失败的请求
    if (turnstile && !turnstileDisabled() && !tsToken) {
      setError(t('please_complete_captcha'));
      return;
    }
    setError('');
    submittingRef.current = true;
    try {
      await onSubmit?.({ html, attachAids: attach.map((a) => a.aid), turnstileToken: tsToken });
    } catch (e) {
      setError(apiErrorMessage(e, t('submit_failed')));
    } finally {
      submittingRef.current = false;
      // token 一次性（官方口径：300s 过期、siteverify 校验一次即消耗）⇒ 不论成败都重挂换发
      if (turnstile) {
        setTsToken('');
        setTsNonce((n) => n + 1);
      }
    }
  };

  /**
   * 外部按钮入口（发帖页把「发表主题」并入内容语言行）：渲染期同步最新闭包，
   * 页面按钮调用 ref 即走本组件 submit —— 空正文 / 人机验证未完成的拦截与提示仍留在编辑器内。
   */
  if (submitRef) submitRef.current = () => void submit();

  return (
    <div className="rounded-[4px] border border-input-line bg-card transition-colors focus-within:border-[#a0cfff] focus-within:ring-3 focus-within:ring-[rgba(64,158,255,0.25)]">
      {quoted && (
        <blockquote className="mx-3 mt-3 border-l-[5px] border-brand bg-zh-quote px-3 py-2 text-xs text-ink-soft">
          {t('reply')} <span className="font-medium">#{quoted.pid}</span> {quoted.username}：{quoted.snippet}
        </blockquote>
      )}
      <div className="flex flex-wrap items-center gap-1 border-b border-zh-line px-2 py-1.5">
        <button
          type="button"
          className={btn}
          disabled={!editor || !toolbarState.canUndo}
          title={t('editor_undo')}
          onClick={() => editor?.chain().focus().undo().run()}
        >
          {t('editor_undo')}
        </button>
        <button
          type="button"
          className={btn}
          disabled={!editor || !toolbarState.canRedo}
          title={t('editor_redo')}
          onClick={() => editor?.chain().focus().redo().run()}
        >
          {t('editor_redo')}
        </button>
        <ToolbarMenu label={t('editor_history')} title={t('editor_history')} disabled={!editor} widthClass="w-64">
          {(close) =>
            historyList.length === 0 ? (
              <p className="px-2 py-1.5 text-xs text-zh-grey">{t('editor_history_empty')}</p>
            ) : (
              <div className="max-h-64 overflow-y-auto">
                {[...historyList].reverse().map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    role="menuitem"
                    className="flex w-full items-start gap-2 rounded-[4px] px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent"
                    onClick={() => {
                      restoreHistory(h);
                      close();
                    }}
                  >
                    <span className="shrink-0 tabular-nums text-zh-grey">{formatHistoryTime(h.at)}</span>
                    <span className="min-w-0 flex-1 truncate">{historySnippet(h.html) || '—'}</span>
                  </button>
                ))}
              </div>
            )
          }
        </ToolbarMenu>

        <ToolbarSep />

        <ToolbarMenu
          label={t('editor_format')}
          title={t('editor_format')}
          active={toolbarState.headingLevel > 0}
          disabled={!editor}
          widthClass="w-36"
        >
          {(close) => (
            <>
              <MenuItem
                active={toolbarState.headingLevel === 0}
                onClick={() => {
                  editor?.chain().focus().setParagraph().run();
                  close();
                }}
              >
                {t('editor_paragraph')}
              </MenuItem>
              {([1, 2, 3, 4, 5, 6] as const).map((level) => (
                <MenuItem
                  key={level}
                  active={toolbarState.headingLevel === level}
                  onClick={() => {
                    editor?.chain().focus().setHeading({ level }).run();
                    close();
                  }}
                >
                  {t('editor_heading', { level })}
                </MenuItem>
              ))}
            </>
          )}
        </ToolbarMenu>
        <button
          type="button"
          className={cx(btn, toolbarState.bold && toolbarActive)}
          disabled={!editor}
          aria-pressed={toolbarState.bold}
          onClick={() => editor?.chain().focus().toggleBold().run()}
        >
          {t('bold_label')}
        </button>
        <button
          type="button"
          className={cx(btn, toolbarState.italic && toolbarActive)}
          disabled={!editor}
          aria-pressed={toolbarState.italic}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
        >
          {t('italic_label')}
        </button>

        <ToolbarMenu
          label={t('editor_text_color')}
          title={t('editor_text_color')}
          active={!!toolbarState.color}
          disabled={!editor}
          widthClass="w-40"
        >
          {(close) => (
            <div>
              <div className="grid grid-cols-5 gap-1 p-1" role="group" aria-label={t('editor_text_color')}>
                {TEXT_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={color}
                    title={color}
                    className={cx(
                      'size-5 rounded-[3px] border border-zh-line transition-transform hover:scale-110',
                      toolbarState.color.toLowerCase() === color && 'ring-2 ring-brand ring-offset-1',
                    )}
                    style={{ backgroundColor: color }}
                    onClick={() => {
                      applyTextColor(color);
                      close();
                    }}
                  />
                ))}
              </div>
              <div className="mt-1 flex items-center justify-between gap-1 border-t border-zh-line px-1 pt-1.5">
                <button
                  type="button"
                  className="rounded-[4px] px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:text-brand"
                  onClick={() => {
                    applyTextColor('');
                    close();
                  }}
                >
                  {t('editor_color_default')}
                </button>
                <label className="flex items-center gap-1 text-xs text-muted-foreground">
                  {t('editor_color_custom')}
                  <input
                    type="color"
                    className="size-5 cursor-pointer rounded-[3px] border border-zh-line bg-transparent p-0"
                    value={toColorInputValue(toolbarState.color)}
                    aria-label={t('editor_color_custom')}
                    onChange={(e) => applyTextColor(e.target.value)}
                  />
                </label>
              </div>
            </div>
          )}
        </ToolbarMenu>
        <ToolbarMenu
          label={t('editor_background_color')}
          title={t('editor_background_color')}
          active={!!toolbarState.backgroundColor}
          disabled={!editor}
          widthClass="w-40"
        >
          {(close) => (
            <div>
              <div className="grid grid-cols-5 gap-1 p-1" role="group" aria-label={t('editor_background_color')}>
                {BACKGROUND_COLORS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={color}
                    title={color}
                    className={cx(
                      'size-5 rounded-[3px] border border-zh-line transition-transform hover:scale-110',
                      toolbarState.backgroundColor.toLowerCase() === color && 'ring-2 ring-brand ring-offset-1',
                    )}
                    style={{ backgroundColor: color }}
                    onClick={() => {
                      applyBackgroundColor(color);
                      close();
                    }}
                  />
                ))}
              </div>
              <div className="mt-1 flex items-center justify-between gap-1 border-t border-zh-line px-1 pt-1.5">
                <button
                  type="button"
                  className="rounded-[4px] px-1.5 py-0.5 text-xs text-muted-foreground transition-colors hover:text-brand"
                  onClick={() => {
                    applyBackgroundColor('');
                    close();
                  }}
                >
                  {t('editor_background_clear')}
                </button>
                <label className="flex items-center gap-1 text-xs text-muted-foreground">
                  {t('editor_color_custom')}
                  <input
                    type="color"
                    className="size-5 cursor-pointer rounded-[3px] border border-zh-line bg-transparent p-0"
                    value={toColorInputValue(toolbarState.backgroundColor, '#fff3bf')}
                    aria-label={t('editor_color_custom')}
                    onChange={(e) => applyBackgroundColor(e.target.value)}
                  />
                </label>
              </div>
            </div>
          )}
        </ToolbarMenu>
        <ToolbarMenu
          label={t('editor_more')}
          title={t('editor_more')}
          active={toolbarState.strike || toolbarState.underline}
          disabled={!editor}
          widthClass="w-36"
        >
          {(close) => (
            <>
              <MenuItem
                active={toolbarState.strike}
                onClick={() => {
                  editor?.chain().focus().toggleStrike().run();
                  close();
                }}
              >
                {t('editor_strike')}
              </MenuItem>
              <MenuItem
                active={toolbarState.underline}
                onClick={() => {
                  editor?.chain().focus().toggleUnderline().run();
                  close();
                }}
              >
                {t('editor_underline')}
              </MenuItem>
              <MenuItem
                onClick={() => {
                  editor?.chain().focus().unsetAllMarks().clearNodes().run();
                  close();
                }}
              >
                {t('editor_clear_format')}
              </MenuItem>
            </>
          )}
        </ToolbarMenu>

        <ToolbarSep />

        <ToolbarMenu
          label={t('editor_list')}
          title={t('editor_list')}
          active={toolbarState.bulletList || toolbarState.orderedList}
          disabled={!editor}
          widthClass="w-36"
        >
          {(close) => (
            <>
              <MenuItem
                active={toolbarState.bulletList}
                onClick={() => {
                  editor?.chain().focus().toggleBulletList().run();
                  close();
                }}
              >
                {t('editor_bullet_list')}
              </MenuItem>
              <MenuItem
                active={toolbarState.orderedList}
                onClick={() => {
                  editor?.chain().focus().toggleOrderedList().run();
                  close();
                }}
              >
                {t('editor_ordered_list')}
              </MenuItem>
            </>
          )}
        </ToolbarMenu>
        <ToolbarMenu
          label={t('editor_align')}
          title={t('editor_align')}
          active={toolbarState.align !== 'left'}
          disabled={!editor}
          widthClass="w-40"
        >
          {(close) => (
            <>
              {ALIGN_ITEMS.map(([alignment, key]) => (
                <MenuItem
                  key={alignment}
                  active={toolbarState.align === alignment}
                  onClick={() => {
                    applyAlign(alignment);
                    close();
                  }}
                >
                  {t(key)}
                </MenuItem>
              ))}
            </>
          )}
        </ToolbarMenu>
        <button
          type="button"
          className={btn}
          disabled={!editor}
          onClick={() => editor?.chain().focus().setHorizontalRule().run()}
        >
          {t('editor_horizontal_rule')}
        </button>
        <button
          type="button"
          className={cx(btn, toolbarState.blockquote && toolbarActive)}
          disabled={!editor}
          aria-pressed={toolbarState.blockquote}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
        >
          {t('quote')}
        </button>

        <ToolbarSep />

        <ToolbarMenu
          label={t('editor_code')}
          title={t('editor_code')}
          active={toolbarState.code || toolbarState.codeBlock}
          disabled={!editor}
          widthClass="w-36"
        >
          {(close) => (
            <>
              <MenuItem
                active={toolbarState.code}
                onClick={() => {
                  editor?.chain().focus().toggleCode().run();
                  close();
                }}
              >
                {t('inline_code')}
              </MenuItem>
              <MenuItem
                active={toolbarState.codeBlock}
                onClick={() => {
                  editor?.chain().focus().toggleCodeBlock().run();
                  close();
                }}
              >
                {t('code_block')}
              </MenuItem>
            </>
          )}
        </ToolbarMenu>
        <button
          type="button"
          className={cx(btn, toolbarState.link && toolbarActive)}
          disabled={!editor}
          aria-pressed={toolbarState.link}
          onClick={insertLink}
        >
          {t('link_label')}
        </button>

        <ToolbarSep />

        <button type="button" className={btn} disabled={!editor || uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? t('uploading_dots') : t('insert_image')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void onPickImage(e.target.files?.[0])}
        />
        <button type="button" className={btn} disabled={!editor || uploading} onClick={() => rawRef.current?.click()}>
          {uploading ? t('uploading_dots') : t('attach_short')}
        </button>
        <input ref={rawRef} type="file" className="hidden" onChange={(e) => void onPickFile(e.target.files?.[0])} />
        {/* 插入视频：粘贴/输入 B 站、YouTube 等分享链接，正文里落成可播放的 iframe */}
        <button type="button" className={btn} disabled={!editor} onClick={insertVideo}>
          {t('insert_video')}
        </button>
        {/* 表情面板：126 张 emoicon，插入 <img class="em_icon"> */}
        <button
          type="button"
          className={cx(btn, emojiOpen && toolbarActive)}
          disabled={!editor}
          onClick={() => setEmojiOpen((v) => !v)}
        >
          {t('emoji_label')}
        </button>
        {/* 插入付费内容（正文中插入 [ttPay] 标记段） */}
        {allowSell && (
          <button
            type="button"
            className={btn}
            disabled={!editor}
            onClick={() => {
              editor?.chain().focus().insertContent(`[ttPay]${t('paid_content_placeholder')}[/ttPay]`).run();
              emit(editor, attachRef.current);
            }}
          >
            {t('insert_paid_content')}
          </button>
        )}
      </div>
      {/* 表情面板（高 145px 滚动，hover 放大 1.5） */}
      {emojiOpen && editor && (
        <div className="qqface-panel mx-3 mt-2 grid grid-cols-9 gap-1.5 rounded-[5px] bg-lt-aid p-2.5" role="group" aria-label={t('emoji_label')}>
          {Array.from({ length: EMOJI_COUNT }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              className="flex items-center justify-center rounded-[3px] p-0.5 transition-transform hover:scale-125"
              aria-label={`emoji ${n}`}
              onClick={() => {
                editor.chain().focus().insertContent(`<img src="/emoicon/${n}.png" alt="em_${n}" class="em_icon">`).run();
                emit(editor, attachRef.current);
              }}
            >
              <img src={`/emoicon/${n}.png`} alt="" className="size-6" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      <EditorContent editor={editor} />
      {/* 已上传附件条：图片给出缩略图预览（点击新窗口打开原图），文件名可读 + 独立移除按钮。
          注意不要用 bg-muted：.theme-zh 里 --color-muted 与 --color-muted-foreground 同为 #909399，
          bg-muted + text-muted-foreground 会变成一块纯灰方块（文字与底色同色看不见）。 */}
      {attach.length > 0 && (
        <div className="mx-3 mb-2 flex flex-wrap items-center gap-1.5 rounded-[6px] border border-zh-line bg-lt-aid px-2.5 py-2 text-xs">
          <span className="mr-0.5 inline-flex shrink-0 items-center gap-1 text-ink-soft">
            <Icon name="attachment" className="size-3.5 text-lt-grey" />
            {t('attach_list')}
            <span className="text-lt-grey">{t('attach_count', { count: attach.length })}</span>
          </span>
          {attach.map((a) => (
            <span
              key={a.aid}
              className="inline-flex max-w-full items-center gap-1.5 rounded-[6px] border border-zh-line bg-card py-1 pl-1 pr-1 text-xs text-ink transition-colors hover:border-zh-brand-2"
            >
              {a.isImage && a.url ? (
                <a
                  href={a.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block size-8 shrink-0 overflow-hidden rounded-[4px] bg-lt-aid"
                  title={`${t('image_short')} · ${a.name}`}
                >
                  <img src={a.url} alt={a.name} className="size-full object-cover" loading="lazy" />
                </a>
              ) : (
                <span className="grid size-8 shrink-0 place-items-center rounded-[4px] bg-lt-aid text-lt-grey" aria-hidden="true">
                  <Icon name={a.isImage ? 'image' : 'file'} className="size-4" />
                </span>
              )}
              <span className="max-w-[10rem] truncate leading-5" title={a.name}>
                {a.name}
              </span>
              <button
                type="button"
                className="grid size-5 shrink-0 place-items-center rounded-full text-lt-grey transition-colors hover:bg-zh-row-hover hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
                aria-label={`${t('delete')} ${a.name}`}
                title={t('delete')}
                onClick={() => removeAttach(a.aid)}
              >
                <Icon name="close" className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      {turnstile && <Turnstile key={tsNonce} onToken={setTsToken} />}
      {error && <p className="px-3 pb-2 text-xs text-destructive">{error}</p>}
      {!hideSubmitBar && onSubmit && (
        <div className="flex items-center gap-2 border-t border-border px-3 py-2">
          <Button
            type="button"
            loading={busy}
            loadingText={t('submitting_dots')}
            disabled={busy || uploading || !editor}
            onClick={() => void submit()}
          >
            {submitLabel}
          </Button>
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel}>
              {t('cancel_label')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
