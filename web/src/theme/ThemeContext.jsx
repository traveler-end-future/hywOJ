import React, { createContext, useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { THEME_PRESETS, PRESET_NAMES } from './presets.js';

// Theme mode follows the system by default; persisted choices live in localStorage.
const PRESET_KEY = 'hywoj_theme_preset';
const MODE_KEY = 'hywoj_theme_mode';
const RADIUS_KEY = 'hywoj_theme_radius';
const QUOTE_KIND_KEY = 'hywoj_theme_quote_kind';

const ThemeContext = createContext(null);
export const useTheme = () => useContext(ThemeContext);

function normalizePreset(raw) {
  return PRESET_NAMES.includes(raw) ? raw : 'default';
}
function normalizeMode(raw) {
  return raw === 'light' || raw === 'dark' ? raw : 'auto';
}
function normalizeQuoteKind(raw) {
  return raw === 'meme' ? 'meme' : 'saying';
}
function readStored() {
  try {
    return {
      preset: normalizePreset(localStorage.getItem(PRESET_KEY)),
      mode: normalizeMode(localStorage.getItem(MODE_KEY)),
      radius: localStorage.getItem(RADIUS_KEY) !== '0',
      quoteKind: normalizeQuoteKind(localStorage.getItem(QUOTE_KIND_KEY)),
    };
  } catch {
    return { preset: 'default', mode: 'auto', radius: true, quoteKind: 'saying' };
  }
}

// Map the semantic --ui-* palette onto hywOJ's existing CSS variable names,
// so every page picks up the theme without touching its markup.
function applyPalette(vars) {
  const root = document.documentElement;
  const set = (key, value) => { if (value) root.style.setProperty(key, value); };

  // Full luogu.me semantic variables (usable by new UI and markdown styles).
  const uiMap = {
    bodyColor: '--ui-body-color', bodyGradientStart: '--ui-body-gradient-start',
    bodyGradientEnd: '--ui-body-gradient-end', primaryColor: '--ui-primary-color',
    primaryColorHover: '--ui-primary-color-hover', primaryColorPressed: '--ui-primary-color-pressed',
    primaryColorSuppl: '--ui-primary-color-suppl', cardColor: '--ui-card-color',
    translucentCardColor: '--ui-translucent-card-color', cardTitleColor: '--ui-card-title-color',
    textColor: '--ui-text-color', secondaryTextColor: '--ui-secondary-text-color',
    mutedTextColor: '--ui-muted-text-color', borderColor: '--ui-border-color',
    panelColor: '--ui-panel-color', controlColor: '--ui-control-color',
    controlColorFocus: '--ui-control-color-focus', controlColorDisabled: '--ui-control-color-disabled',
    controlTextColor: '--ui-control-text-color', controlPlaceholderColor: '--ui-control-placeholder-color',
    controlBorderColor: '--ui-control-border-color', controlBorderHoverColor: '--ui-control-border-hover-color',
    controlBorderFocusColor: '--ui-control-border-focus-color', controlTagColor: '--ui-control-tag-color',
    controlTagTextColor: '--ui-control-tag-text-color', sliderRailColor: '--ui-slider-rail-color',
    sliderRailHoverColor: '--ui-slider-rail-hover-color', sliderFillColor: '--ui-slider-fill-color',
    sliderFillHoverColor: '--ui-slider-fill-hover-color', sliderHandleColor: '--ui-slider-handle-color',
    backTopColor: '--ui-back-top-color', backTopHoverColor: '--ui-back-top-hover-color',
    backTopIconColor: '--ui-back-top-icon-color', backTopIconHoverColor: '--ui-back-top-icon-hover-color',
    codeBackgroundColor: '--ui-code-background-color', codeTextColor: '--ui-code-text-color',
    inlineCodeBackgroundColor: '--ui-inline-code-background-color',
    inlineCodeTextColor: '--ui-inline-code-text-color', markBackgroundColor: '--ui-mark-background-color',
    tableHeaderColor: '--ui-table-header-color', scrollbarTrackColor: '--ui-scrollbar-track-color',
    scrollbarThumbColor: '--ui-scrollbar-thumb-color', copyButtonBackgroundColor: '--ui-copy-button-background-color',
    copyButtonTextColor: '--ui-copy-button-text-color', footerTextColor: '--ui-footer-text-color',
    linkColor: '--ui-link-color', linkHoverColor: '--ui-link-hover-color', infoColor: '--ui-info-color',
    successColor: '--ui-success-color', warningColor: '--ui-warning-color', errorColor: '--ui-error-color',
    alertInfoBackgroundColor: '--ui-alert-info-background-color', alertSuccessBackgroundColor: '--ui-alert-success-background-color',
    alertWarningBackgroundColor: '--ui-alert-warning-background-color', alertErrorBackgroundColor: '--ui-alert-error-background-color',
    orangeColor: '--ui-orange-color', cyanColor: '--ui-cyan-color', mutedAccentColor: '--ui-muted-accent-color',
    cardShadow: '--ui-card-shadow', elevatedShadow: '--ui-elevated-shadow', focusRingShadow: '--ui-focus-ring-shadow',
    cardRadius: '--ui-card-radius', pillRadius: '--ui-pill-radius', iconColor: '--ui-icon-color',
    userRedColor: '--ui-user-red-color', userOrangeColor: '--ui-user-orange-color',
    userPurpleColor: '--ui-user-purple-color', userGreenColor: '--ui-user-green-color',
    userBlueColor: '--ui-user-blue-color', userGrayColor: '--ui-user-gray-color',
    userCheaterColor: '--ui-user-cheater-color', prizeGreenColor: '--ui-prize-green-color',
    prizeBlueColor: '--ui-prize-blue-color', prizeGoldColor: '--ui-prize-gold-color',
    categoryPersonalColor: '--ui-category-personal-color', categorySolutionColor: '--ui-category-solution-color',
    categoryTechColor: '--ui-category-tech-color', categoryAlgorithmColor: '--ui-category-algorithm-color',
    categoryLifeColor: '--ui-category-life-color', categoryStudyColor: '--ui-category-study-color',
    categoryFunColor: '--ui-category-fun-color', categoryChatColor: '--ui-category-chat-color',
    categoryUnknownColor: '--ui-category-unknown-color',
  };
  for (const [key, cssVar] of Object.entries(uiMap)) set(cssVar, vars[key]);

  // Bridge to hywOJ's legacy variable names.
  set('--primary', vars.primaryColor);
  set('--primary-dark', vars.primaryColorPressed);
  set('--primary-soft', vars.panelColor);
  set('--accent', vars.orangeColor);
  set('--success', vars.successColor);
  set('--danger', vars.errorColor);
  set('--warning', vars.warningColor);
  set('--text', vars.textColor);
  set('--text-2', vars.secondaryTextColor);
  set('--text-3', vars.mutedTextColor);
  set('--border', vars.borderColor);
  set('--bg', vars.bodyColor);
  set('--card', vars.cardColor);
  set('--shadow', vars.cardShadow);
  set('--shadow-hover', vars.elevatedShadow);
  set('--radius', vars.cardRadius);
}

export function ThemeProvider({ children }) {
  const [{ preset, mode, radius, quoteKind }, setSelection] = useState(readStored);
  const [systemDark, setSystemDark] = useState(() =>
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (e) => setSystemDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const scheme = mode === 'auto' ? (systemDark ? 'dark' : 'light') : mode;

  useLayoutEffect(() => {
    const vars = THEME_PRESETS[preset][scheme];
    applyPalette(vars);
    const root = document.documentElement;
    root.dataset.theme = scheme;
    root.style.colorScheme = scheme;
    root.dataset.radius = radius ? 'round' : 'sharp';
    try {
      localStorage.setItem(PRESET_KEY, preset);
      localStorage.setItem(MODE_KEY, mode);
      localStorage.setItem(RADIUS_KEY, radius ? '1' : '0');
      localStorage.setItem(QUOTE_KIND_KEY, quoteKind);
    } catch { /* storage may be unavailable */ }
  }, [preset, mode, scheme, radius, quoteKind]);

  const value = useMemo(() => ({
    preset, mode, scheme, systemDark, radius, quoteKind,
    setPreset: (name) => setSelection(s => ({ ...s, preset: normalizePreset(name) })),
    setMode: (m) => setSelection(s => ({ ...s, mode: normalizeMode(m) })),
    setRadius: (on) => setSelection(s => ({ ...s, radius: !!on })),
    setQuoteKind: (k) => setSelection(s => ({ ...s, quoteKind: normalizeQuoteKind(k) })),
    presets: THEME_PRESETS,
  }), [preset, mode, scheme, systemDark, radius, quoteKind]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}
