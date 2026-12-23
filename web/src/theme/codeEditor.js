// 编辑器代码主题：对齐参考项目（SYZOJ / AlgoBeat）的 Monaco Tomorrow 主题。
// 亮色为 Tomorrow（白底深字），深色为 Tomorrow Night（深底浅字）；
// 具体色值来自 main.css 的 --code-* 变量，深色模式下由 html[data-theme='dark'] 覆盖，
// 切换主题时编辑器配色随之联动，不会出现深色模式白底黑字。
import { EditorView } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { createTheme } from '@uiw/codemirror-themes';

export const CODE_FONT = "'Fira Mono', 'Bitstream Vera Sans Mono', 'Menlo', 'Consolas', 'Lucida Console', 'Source Han Sans SC', 'Noto Sans CJK SC', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft Yahei', monospace";

function makeTomorrowTheme(dark) {
  const C = {
    fg: 'var(--code-fg)',
    bg: 'var(--code-bg)',
    comment: 'var(--code-comment)',
    gray: 'var(--code-gray)',
    red: 'var(--code-red)',
    orange: 'var(--code-orange)',
    gold: 'var(--code-gold)',
    green: 'var(--code-green)',
    cyan: 'var(--code-cyan)',
    blue: 'var(--code-blue)',
    purple: 'var(--code-purple)',
    selection: 'var(--code-selection)',
    line: 'var(--code-line)',
    gutter: 'var(--code-gutter)',
    border: 'var(--code-border)',
  };
  const caret = dark ? '#e6edf5' : '#000000';
  const base = createTheme({
    theme: dark ? 'dark' : 'light',
    settings: {
      background: C.bg,
      foreground: C.fg,
      caret,
      selection: C.selection,
      selectionMatch: C.selection,
      lineHighlight: C.line,
      gutterBackground: C.bg,
      gutterForeground: C.gutter,
      gutterActiveForeground: caret,
      gutterBorder: 'transparent',
      fontFamily: CODE_FONT,
      fontSize: '14px',
    },
    styles: [
      { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: C.comment },
      { tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.labelName, t.modifier, t.meta, t.macroName, t.typeName, t.definition(t.typeName)], color: C.purple },
      { tag: [t.operatorKeyword, t.operator, t.derefOperator, t.arithmeticOperator, t.logicOperator, t.bitwiseOperator, t.compareOperator, t.updateOperator, t.definitionOperator, t.typeOperator, t.controlOperator], color: C.cyan },
      { tag: [t.className, t.definition(t.className)], color: C.gold },
      { tag: [t.string, t.character, t.attributeValue, t.docString], color: C.green },
      { tag: [t.regexp, t.escape], color: C.red },
      { tag: [t.variableName, t.propertyName, t.definition(t.propertyName), t.attributeName, t.tagName, t.special(t.variableName), t.self], color: C.red },
      { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.variableName), t.definition(t.propertyName)], color: C.blue },
      { tag: [t.number, t.literal, t.bool, t.null, t.atom, t.unit, t.annotation], color: C.orange },
      { tag: [t.link, t.url], color: C.blue, textDecoration: 'underline' },
      { tag: [t.heading], color: C.green, fontWeight: '700' },
      { tag: [t.strong], fontWeight: '700' },
      { tag: [t.emphasis], fontStyle: 'italic' },
      { tag: [t.strikethrough], textDecoration: 'line-through' },
      { tag: [t.inserted], color: C.green },
      { tag: [t.deleted], color: C.red },
      { tag: [t.changed], color: C.orange },
      { tag: [t.invalid], color: '#ffffff', backgroundColor: C.red },
      // 预处理指令 #include 后的头文件（constant.other）走灰色，和参考主题一致。
      { tag: [t.special(t.string)], color: C.gray },
      { tag: [t.punctuation, t.separator, t.bracket], color: C.fg },
    ],
  });

  // 交互与排版：Fira Mono 14px/22px、1px 光标、隐藏滚动条、Ctrl/Cmd 多光标、
  // 禁用右键菜单，并用 --code-* 变量适配浅/深色主题。
  const chrome = EditorView.theme({
    '&': { backgroundColor: C.bg, color: C.fg },
    '.cm-scroller': { fontFamily: CODE_FONT, fontSize: '14px', lineHeight: '22px', scrollbarWidth: 'none' },
    '.cm-content': { caretColor: caret },
    '.cm-scroller::-webkit-scrollbar': { width: '0', height: '0' },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: caret, borderLeftWidth: '1px' },
    '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection': { backgroundColor: C.selection },
    '.cm-selectionMatch': { backgroundColor: C.selection },
    '.cm-activeLine': { backgroundColor: C.line },
    '.cm-gutters': { backgroundColor: C.bg, color: C.gutter, border: 'none', borderRight: 'none' },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 8px 0 6px', minWidth: '4ch' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: caret, fontWeight: '500' },
    '.cm-foldGutter .cm-gutterElement': { color: C.gutter },
    '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
      backgroundColor: dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(0, 0, 0, 0.06)', outline: 'none',
    },
    '.cm-tooltip': { backgroundColor: C.bg, border: `1px solid ${C.border}`, color: C.fg },
    '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: C.line, color: C.fg },
  }, { dark });

  return [
    base,
    chrome,
    EditorView.clickAddsSelectionRange.of(e => e.ctrlKey || e.metaKey),
    EditorView.domEventHandlers({ contextmenu: () => true }),
  ];
}

export const tomorrow = makeTomorrowTheme(false);
export const tomorrowDark = makeTomorrowTheme(true);
