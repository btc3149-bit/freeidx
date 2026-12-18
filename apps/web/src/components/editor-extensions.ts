/**
 * 富文本编辑器扩展（发帖/回帖工具栏）：
 *  - TextColor：文字颜色 → <span style="color:#rrggbb">；
 *  - BackgroundColor：文字背景 → <span style="background-color:#rrggbb">；
 *  - TextAlign：段落/标题对齐 → style="text-align:center" 等。
 *
 * 为什么不用官方 extra 包：项目只装了 StarterKit + image/placeholder，自实现可避免新增依赖；
 * 输出必须与 apps/api 的 HTML 白名单（sanitize.ts）保持同一口径：
 *  - 颜色只用 3~6 位 hex / rgb()，可过 WHITE_CSS.color / background-color 的 P.color；
 *  - 对齐只用 left/center/right/justify 四个白名单值；
 *  - 只输出 style 属性（span/p/h1-h6 均在 WHITE_TAG 内，style 走 filterStyle 白名单）。
 */
import { Extension, Mark, mergeAttributes, type Editor } from '@tiptap/react';

/** 工具栏可选对齐（与服务端 WHITE_CSS['text-align'] 枚举一致） */
export const TEXT_ALIGNMENTS = ['left', 'center', 'right', 'justify'] as const;
export type TextAlignment = (typeof TEXT_ALIGNMENTS)[number];

const isTextAlignment = (value: string): value is TextAlignment =>
  (TEXT_ALIGNMENTS as readonly string[]).includes(value);

/** 文字颜色预设（6 位 hex：服务端 P.color 白名单只接受 3~6 位 hex / rgb() / 关键字） */
export const TEXT_COLORS = [
  '#000000',
  '#495057',
  '#868e96',
  '#adb5bd',
  '#ffffff',
  '#e03131',
  '#f08c00',
  '#f59f00',
  '#2f9e44',
  '#0c8599',
  '#1971c2',
  '#4263eb',
  '#6741d9',
  '#ae3ec9',
  '#c2255c',
] as const;

/** 背景色预设（浅色高亮，保证正文可读） */
export const BACKGROUND_COLORS = [
  '#fff3bf',
  '#ffe8cc',
  '#ffc9c9',
  '#d0ebff',
  '#d3f9d8',
  '#e5dbff',
  '#f8f0fc',
  '#e9ecef',
  '#ffd43b',
  '#ffa94d',
  '#ff8787',
  '#74c0fc',
  '#8ce99a',
  '#b197fc',
  '#f783ac',
  '#ced4da',
] as const;

/**
 * 粘贴/读取旧稿时浏览器会把 inline style 里的颜色序列化成 rgb()/rgba()：
 * 归一成 #rrggbb（丢弃 alpha 四舍五入为实色），既让预设色高亮匹配，也让输出保持稳定。
 * 其余写法（关键字、已是 hex）原样保留（服务端 P.color 同样接受）。
 */
export function normalizeCssColor(value: string | null | undefined): string | null {
  const v = String(value ?? '').trim();
  if (!v) return null;
  const shortHex = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(v);
  if (shortHex) return `#${shortHex[1]}${shortHex[1]}${shortHex[2]}${shortHex[2]}${shortHex[3]}${shortHex[3]}`.toLowerCase();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  const m = /^rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})(?:[\s,/]+[\d.]+%?)?\s*\)$/i.exec(v);
  if (m) {
    const toHex = (s: string) => Math.min(255, Number(s)).toString(16).padStart(2, '0');
    return `#${toHex(m[1]!)}${toHex(m[2]!)}${toHex(m[3]!)}`;
  }
  return v;
}

/** <input type="color"> 只接受 #rrggbb；其余值回退到 fallback */
export function toColorInputValue(color: string, fallback = '#000000'): string {
  const normalized = normalizeCssColor(color);
  return normalized && /^#[0-9a-f]{6}$/.test(normalized) ? normalized : fallback;
}

export const TextColor = Mark.create({
  name: 'textColor',
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element) => normalizeCssColor((element as HTMLElement).style.color),
        renderHTML: (attributes) => (attributes.color ? { style: `color:${attributes.color}` } : {}),
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'span',
        getAttrs: (element) => (normalizeCssColor((element as HTMLElement).style.color) ? null : false),
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes), 0];
  },
});

export const BackgroundColor = Mark.create({
  name: 'backgroundColor',
  addAttributes() {
    return {
      backgroundColor: {
        default: null,
        parseHTML: (element) => normalizeCssColor((element as HTMLElement).style.backgroundColor),
        renderHTML: (attributes) =>
          attributes.backgroundColor ? { style: `background-color:${attributes.backgroundColor}` } : {},
      },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'span',
        getAttrs: (element) => (normalizeCssColor((element as HTMLElement).style.backgroundColor) ? null : false),
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes), 0];
  },
});

export const TextAlign = Extension.create({
  name: 'textAlign',
  addGlobalAttributes() {
    return [
      {
        types: ['heading', 'paragraph'],
        attributes: {
          textAlign: {
            default: null,
            parseHTML: (element) => {
              const value = (element as HTMLElement).style.textAlign;
              return isTextAlignment(value) ? value : null;
            },
            renderHTML: (attributes) => {
              const value = attributes.textAlign;
              if (typeof value !== 'string' || !isTextAlignment(value) || value === 'left') return {};
              return { style: `text-align:${value}` };
            },
          },
        },
      },
    ];
  },
});

/** 给选区覆盖的所有段落/标题设置对齐（left 归一为 null，保持默认输出干净） */
export function setTextAlignment(editor: Editor, alignment: TextAlignment): void {
  const value = alignment === 'left' ? null : alignment;
  editor
    .chain()
    .focus()
    .command(({ tr, state }) => {
      const { from, to } = state.selection;
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return;
        if ((node.attrs.textAlign ?? null) === value) return;
        tr.setNodeMarkup(pos, undefined, { ...node.attrs, textAlign: value });
      });
      return true;
    })
    .run();
}
