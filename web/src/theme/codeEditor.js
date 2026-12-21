// 编辑器代码主题：对齐参考项目（SYZOJ / AlgoBeat）的 Monaco Tomorrow 主题。
// 配色取自 monaco-editor-tomorrow.js：背景 #ffffff、前景 #4d4d4c，
// token 色与文章代码块使用的 syntect-tomorrow 保持一致。
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { createTheme } from '@uiw/codemirror-themes';

export const CODE_FONT = "'Fira Mono', 'Bitstream Vera Sans Mono', 'Menlo', 'Consolas', 'Lucida Console', 'Source Han Sans SC', 'Noto Sans CJK SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft Yahei', monospace";

const T = {
  fg: '#4d4d4c',
  bg: '#ffffff',
  comment: '#8e908c',
  gray: '#666969',
  red: '#c82829',
  orange: '#f5871f',
  gold: '#c99e00',
  green: '#718c00',
  cyan: '#3e999f',
  blue: '#4271ae',
  purple: '#8959a8',
};

const tomorrowBase = createTheme({
  theme: 'light',
  settings: {
    background: T.bg,
    foreground: T.fg,
    caret: '#000000',
    selection: '#d6d6d6',
    selectionMatch: '#d6d6d6',
    lineHighlight: '#efefef',
    gutterBackground: T.bg,
    gutterForeground: '#575756',
    gutterActiveForeground: '#000000',
    gutterBorder: 'transparent',
    fontFamily: CODE_FONT,
    fontSize: '14px',
  },
  styles: [
    { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: T.comment },
    { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.labelName, t.modifier, t.meta, t.macroName, t.typeName, t.definition(t.typeName)], color: T.purple },
    { tag: [t.operatorKeyword, t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.bitwiseOperator, t.compareOperator, t.updateOperator, t.definitionOperator, t.typeOperator, t.controlOperator], color: T.cyan },
    { tag: [t.className, t.definition(t.className)], color: T.gold },
    { tag: [t.string, t.character, t.attributeValue, t.docString], color: T.green },
    { tag: [t.regexp, t.escape], color: T.red },
    { tag: [t.variableName, t.propertyName, t.definition(t.propertyName), t.attributeName, t.tagName, t.special(t.variableName), t.self], color: T.red },
    { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName), t.definition(t.propertyName)], color: T.blue },
    { tag: [t.number, t.literal, t.bool, t.null, t.atom, t.unit, t.annotation], color: T.orange },
    { tag: [t.link, t.url], color: T.blue, textDecoration: 'underline' },
    { tag: [t.heading], color: T.green, fontWeight: '700' },
    { tag: [t.strong], fontWeight: '700' },
    { tag: [t.emphasis], fontStyle: 'italic' },
    { tag: [t.strikethrough], textDecoration: 'line-through' },
    { tag: [t.inserted], color: T.green },
    { tag: [t.deleted], color: T.red },
    { tag: [t.changed], color: T.orange },
    { tag: [t.invalid], color: '#ffffff', backgroundColor: T.red },
    // 预处理指令 #include 后的头文件（constant.other）走灰色，和参考主题一致。
    { tag: [t.special(t.string)], color: T.gray },
    { tag: [t.punctuation, t.separator, t.bracket], color: T.fg },
  ],
});

// 交互与排版：Fira Mono 14px/22px、1px 黑色光标、隐藏滚动条、Ctrl/Cmd 多光标、
// 禁用右键菜单，并用浅色边框与聚焦色对齐参考编辑器的 .editor 样式。
const tomorrowChrome = EditorView.theme({
  '&': { backgroundColor: T.bg, color: T.fg },
  '.cm-scroller': { fontFamily: CODE_FONT, fontSize: '14px', lineHeight: '22px', scrollbarWidth: 'none' },
  '.cm-content': { caretColor: '#000000' },
  '.cm-scroller::-webkit-scrollbar': { width: '0', height: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: '#000000', borderLeftWidth: '1px' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': { backgroundColor: '#d6d6d6' },
  '.cm-selectionMatch': { backgroundColor: '#d6d6d6' },
  '.cm-activeLine': { backgroundColor: '#efefef' },
  '.cm-gutters': { backgroundColor: T.bg, color: '#575756', border: 'none', borderRight: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 6px', minWidth: '4ch' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#000000', fontWeight: '500' },
  '.cm-foldGutter .cm-gutterElement': { color: '#575756' },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': { backgroundColor: 'rgba(0, 0, 0, 0.06)', outline: 'none' },
  '.cm-tooltip': { backgroundColor: T.bg, border: '1px solid #d4d4d5', color: T.fg },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: '#efefef', color: T.fg },
}, { dark: false });

export const tomorrow = [
  tomorrowBase,
  tomorrowChrome,
  EditorView.clickAddsSelectionRange.of(e => e.ctrlKey || e.metaKey),
  EditorView.domEventHandlers({ contextmenu: () => true }),
];
