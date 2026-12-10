/**
 * @quant/ui-kit — Layer-A Invariant Design Grammar & 20-Product Accent Signatures
 *
 * Dual-Layer Design Architecture ("Shared Spine, Category Soul"):
 *   - Layer A (Invariant): 4/8px spacing grid, 120-200ms motion curves, typography
 *     + Indic fallbacks + mandatory `tabular-nums` rules, Light/Dark/AMOLED surfaces.
 *   - Layer B (Category Soul): Per-product Mobbin-benchmarked Accent Signatures across
 *     all 20 flagship Quantrinity products.
 *
 * Zero runtime dependencies (ADR-011). MIT licensed (ADR-023).
 */

export const HIT_TARGET_MIN_PX = 44 as const;
export const ANDROID_HIT_TARGET_MIN_DP = 48 as const;
export const MOBILE_INPUT_MIN_FONT_PX = 16 as const;
export const MOBILE_VIEWPORT_MIN = {
  widthPx: 390,
  heightPx: 844,
} as const;

/**
 * Canonical 4px micro / 8px macro spacing scale (in integer pixels).
 * `0.5` (2px) is reserved strictly for hairline structural offsets.
 */
export const SPACING_PX = {
  '0': 0,
  '0.5': 2,
  '1': 4,
  '2': 8,
  '3': 12,
  '4': 16,
  '5': 20,
  '6': 24,
  '8': 32,
  '10': 40,
  '12': 48,
  '16': 64,
  '20': 80,
  '24': 96,
  '32': 128,
} as const;

export type SpacingToken = keyof typeof SPACING_PX;

export const SPACING = {
  '0': '0px',
  '0.5': '2px',
  '1': '4px',
  '2': '8px',
  '3': '12px',
  '4': '16px',
  '5': '20px',
  '6': '24px',
  '8': '32px',
  '10': '40px',
  '12': '48px',
  '16': '64px',
  '20': '80px',
  '24': '96px',
  '32': '128px',
} as const satisfies Record<SpacingToken, string>;

/**
 * Validate that a numeric pixel spacing belongs to the 4/8px grid
 * (0px, 2px hairline offset, or a positive multiple of 4px).
 */
export function isValidGridSpacingPx(px: number): boolean {
  if (!Number.isFinite(px) || px < 0) return false;
  return px === 0 || px === 2 || px % 4 === 0;
}

export type DensityMode = 'compact' | 'comfortable' | 'immersive';

export interface DensityPreset {
  readonly mode: DensityMode;
  readonly desktopRowHeightPx: number;
  readonly mobileTouchTargetMinPx: number;
  readonly cellPaddingPx: number;
  readonly panelPaddingPx: number;
  readonly gutterPx: number;
}

export const DENSITY_PRESETS = {
  compact: {
    mode: 'compact',
    desktopRowHeightPx: 32,
    mobileTouchTargetMinPx: HIT_TARGET_MIN_PX,
    cellPaddingPx: 12,
    panelPaddingPx: 12,
    gutterPx: 16,
  },
  comfortable: {
    mode: 'comfortable',
    desktopRowHeightPx: 40,
    mobileTouchTargetMinPx: HIT_TARGET_MIN_PX,
    cellPaddingPx: 16,
    panelPaddingPx: 16,
    gutterPx: 20,
  },
  immersive: {
    mode: 'immersive',
    desktopRowHeightPx: 44,
    mobileTouchTargetMinPx: HIT_TARGET_MIN_PX,
    cellPaddingPx: 16,
    panelPaddingPx: 20,
    gutterPx: 24,
  },
} as const satisfies Record<DensityMode, DensityPreset>;

export const RADII_PX = {
  none: 0,
  xs: 2,
  sm: 4,
  md: 8,
  lg: 12,
  xl: 16,
  '2xl': 24,
  full: 9999,
} as const;

export const RADII = {
  none: '0px',
  xs: '2px',
  sm: '4px',
  md: '8px',
  lg: '12px',
  xl: '16px',
  '2xl': '24px',
  full: '9999px',
} as const satisfies Record<keyof typeof RADII_PX, string>;

export const Z_INDEX = {
  base: 0,
  sticky: 10,
  nav: 20,
  drawer: 30,
  palette: 40,
  consent: 50,
  toast: 60,
} as const;

/**
 * Layer-A Motion System: GPU-composited `transform` and `opacity` only,
 * 120-200ms core interaction window, plus instant reduced-motion fallback.
 */
export type MotionCurveName = 'instant' | 'fast' | 'normal' | 'moderate' | 'reduced';

export interface MotionCurveSpec {
  readonly name: MotionCurveName;
  readonly durationMs: number;
  readonly easing: string;
  readonly compositedProperties: readonly ('transform' | 'opacity')[];
  readonly usage: string;
}

export const MOTION = {
  easing: {
    linear: 'linear',
    standard: 'cubic-bezier(0.2, 0, 0, 1)',
    spring: 'cubic-bezier(0.22, 1, 0.36, 1)',
    decelerate: 'cubic-bezier(0, 0, 0.2, 1)',
    accelerate: 'cubic-bezier(0.4, 0, 1, 1)',
  },
  durationMs: {
    instant: 60,
    fast: 120,
    normal: 160,
    moderate: 200,
    reduced: 0,
    reducedOpacityFadeMs: 60,
  },
  curves: {
    instant: {
      name: 'instant',
      durationMs: 60,
      easing: 'linear',
      compositedProperties: ['transform', 'opacity'],
      usage: 'Hover backgrounds, button press scale (0.98), focus ring onset',
    },
    fast: {
      name: 'fast',
      durationMs: 120,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
      compositedProperties: ['transform', 'opacity'],
      usage: 'Tooltips, dropdown menus, chip toggles, tab indicator',
    },
    normal: {
      name: 'normal',
      durationMs: 160,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      compositedProperties: ['transform', 'opacity'],
      usage: 'Cmd+K Command Palette open, QuantID Switcher popover',
    },
    moderate: {
      name: 'moderate',
      durationMs: 200,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      compositedProperties: ['transform', 'opacity'],
      usage: 'Quanti AI Side Drawer slide, Consent Sheet modal/bottom-sheet entrance',
    },
    reduced: {
      name: 'reduced',
      durationMs: 0,
      easing: 'linear',
      compositedProperties: ['opacity'],
      usage: 'Mandatory fallback when prefers-reduced-motion: reduce is active',
    },
  } as const satisfies Record<MotionCurveName, MotionCurveSpec>,
} as const;

export function resolveMotion(
  curve: MotionCurveName,
  reducedMotion = false,
): MotionCurveSpec {
  if (reducedMotion) {
    return MOTION.curves.reduced;
  }
  return MOTION.curves[curve];
}

/**
 * Layer-A Typography System (SIL OFL 1.1 stacks + Indic coverage + `tabular-nums`).
 */
export const TYPOGRAPHY = {
  fontFamily: {
    sans: "'Inter', 'Plus Jakarta Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    display: "'Inter', 'Plus Jakarta Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    body: "'Inter', 'Plus Jakarta Sans', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    serif: "'Newsreader', 'Source Serif 4', Georgia, serif",
    mono: "'JetBrains Mono', 'Fira Code', 'SF Mono', ui-monospace, monospace",
    indic: "'Noto Sans Devanagari', 'Noto Sans Tamil', 'Noto Sans Bengali', 'Noto Sans Telugu', 'Noto Sans Gujarati', 'Inter', system-ui, sans-serif",
    devanagari: "'Noto Sans Devanagari', 'Inter', system-ui, sans-serif",
    tamil: "'Noto Sans Tamil', 'Inter', system-ui, sans-serif",
    bengali: "'Noto Sans Bengali', 'Inter', system-ui, sans-serif",
    telugu: "'Noto Sans Telugu', 'Inter', system-ui, sans-serif",
    gujarati: "'Noto Sans Gujarati', 'Inter', system-ui, sans-serif",
  },
  fontSizePx: {
    '2xs': 11,
    xs: 12,
    sm: 14,
    base: 16,
    lg: 18,
    xl: 20,
    '2xl': 24,
    '3xl': 30,
  },
  fontSize: {
    '2xs': '0.6875rem',
    xs: '0.75rem',
    sm: '0.875rem',
    base: '1rem',
    lg: '1.125rem',
    xl: '1.25rem',
    '2xl': '1.5rem',
    '3xl': '1.875rem',
  },
  lineHeightPx: {
    '2xs': 15,
    xs: 16,
    sm: 20,
    base: 24,
    lg: 28,
    xl: 28,
    '2xl': 32,
    '3xl': 36,
  },
  lineHeight: {
    '2xs': '0.9375rem',
    xs: '1rem',
    sm: '1.25rem',
    base: '1.5rem',
    lg: '1.75rem',
    xl: '1.75rem',
    '2xl': '2rem',
    '3xl': '2.25rem',
  },
  fontWeight: {
    regular: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
    extrabold: 800,
  },
  letterSpacing: {
    tighter: '-0.04em',
    tight: '-0.02em',
    normal: '0em',
    wide: '0.025em',
    wider: '0.05em',
    widest: '0.1em',
  },
} as const;

export const TABULAR_NUMS_CSS_CLASS = 'qui-tabular' as const;

export const TABULAR_NUMS_STYLE = {
  fontVariantNumeric: 'tabular-nums',
  fontFeatureSettings: '"tnum" 1',
} as const;

export const TABULAR_NUMS_RN_STYLE = {
  fontVariant: ['tabular-nums'] as const,
} as const;

export const TABULAR_NUMS_CSS_RULE =
  `.${TABULAR_NUMS_CSS_CLASS} {\n  font-variant-numeric: tabular-nums;\n  font-feature-settings: "tnum" 1;\n}` as const;

export const TABULAR_NUMS_DOMAINS = [
  'currency_minor_units',
  'ledger_rows',
  'credit_estimates',
  'engagement_counters',
  'unread_badges',
  'telemetry_ms',
  'consent_ttl_countdown',
  'timecodes',
] as const;

export interface FormatMinorUnitCurrencyOptions {
  readonly currency?: string;
  readonly locale?: string;
  readonly minorUnitsPerMajor?: number;
}

/**
 * Format integer minor units (e.g. paise / cents) into a display currency string
 * without float arithmetic drift in view components. Fails closed on non-integer input.
 */
export function formatMinorUnitCurrency(
  minorUnits: number,
  options: FormatMinorUnitCurrencyOptions = {},
): string {
  if (!Number.isSafeInteger(minorUnits)) {
    throw new RangeError(
      `formatMinorUnitCurrency requires an integer minor-unit amount; received ${String(minorUnits)}`,
    );
  }
  const currency = options.currency ?? 'INR';
  const locale = options.locale ?? 'en-IN';
  const divisor = options.minorUnitsPerMajor ?? 100;
  if (!Number.isSafeInteger(divisor) || divisor <= 0) {
    throw new RangeError(`minorUnitsPerMajor must be a positive safe integer; received ${String(divisor)}`);
  }

  const sign = minorUnits < 0 ? -1 : 1;
  const abs = Math.abs(minorUnits);
  const whole = Math.floor(abs / divisor);
  const fraction = abs % divisor;
  const majorValue = sign * (whole + fraction / divisor);

  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: divisor === 1 ? 0 : 2,
    maximumFractionDigits: divisor === 1 ? 0 : 2,
  }).format(majorValue);
}

export function formatCompactCount(count: number, locale = 'en-IN'): string {
  if (!Number.isFinite(count)) {
    throw new RangeError(`formatCompactCount requires a finite number; received ${String(count)}`);
  }
  return new Intl.NumberFormat(locale, {
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(count);
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new RangeError(`formatDurationMs requires a non-negative finite number; received ${String(ms)}`);
  }
  if (ms < 1000) {
    return `${Math.round(ms)} ms`;
  }
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatCountdownSeconds(remainingSeconds: number): string {
  if (!Number.isFinite(remainingSeconds)) {
    throw new RangeError(
      `formatCountdownSeconds requires a finite number; received ${String(remainingSeconds)}`,
    );
  }
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Light / Dark / AMOLED Surface Tokens.
 */
export type SurfaceMode = 'light' | 'dark' | 'amoled';

export interface SurfacePalette {
  readonly mode: SurfaceMode;
  readonly canvas: string;
  readonly canvasSubtle: string;
  readonly panel: string;
  readonly panelElevated: string;
  readonly panelOverlay: string;
  readonly border: string;
  readonly borderSubtle: string;
  readonly borderStrong: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly textInverse: string;
  readonly shadowSm: string;
  readonly shadowMd: string;
  readonly shadowLg: string;
  readonly hairlineHighlight: string;
}

export const SURFACE_MODES = {
  light: {
    mode: 'light',
    canvas: '#FFFFFF',
    canvasSubtle: '#F8FAFC',
    panel: '#FFFFFF',
    panelElevated: '#F1F5F9',
    panelOverlay: '#FFFFFF',
    border: '#E2E8F0',
    borderSubtle: '#F1F5F9',
    borderStrong: '#CBD5E1',
    textPrimary: '#0F172A',
    textSecondary: '#475569',
    textMuted: '#64748B',
    textInverse: '#FFFFFF',
    shadowSm: '0 1px 2px rgba(15, 23, 42, 0.06)',
    shadowMd: '0 4px 16px rgba(15, 23, 42, 0.08)',
    shadowLg: '0 12px 32px rgba(15, 23, 42, 0.14)',
    hairlineHighlight: 'none',
  },
  dark: {
    mode: 'dark',
    canvas: '#0C0D10',
    canvasSubtle: '#090A0E',
    panel: '#111318',
    panelElevated: '#161922',
    panelOverlay: '#1B1F2A',
    border: '#232730',
    borderSubtle: '#181C24',
    borderStrong: '#2F3542',
    textPrimary: '#F4F5F7',
    textSecondary: '#A1A6B2',
    textMuted: '#8A909E',
    textInverse: '#090A0E',
    shadowSm: 'none',
    shadowMd: '0 4px 12px rgba(0, 0, 0, 0.45)',
    shadowLg: '0 12px 32px rgba(0, 0, 0, 0.6)',
    hairlineHighlight: 'inset 0 1px 0 rgba(255, 255, 255, 0.04)',
  },
  amoled: {
    mode: 'amoled',
    canvas: '#000000',
    canvasSubtle: '#000000',
    panel: '#111318',
    panelElevated: '#16181C',
    panelOverlay: '#1B1F2A',
    border: '#2F3336',
    borderSubtle: '#232730',
    borderStrong: '#3E4347',
    textPrimary: '#EFF3F4',
    textSecondary: '#A1A6B2',
    textMuted: '#8B98A5',
    textInverse: '#000000',
    shadowSm: 'none',
    shadowMd: 'none',
    shadowLg: 'none',
    hairlineHighlight: 'inset 0 1px 0 rgba(255, 255, 255, 0.04)',
  },
} as const satisfies Record<SurfaceMode, SurfacePalette>;

export interface SemanticTone {
  readonly base: string;
  readonly accessibleSurface: string;
  readonly mutedLight: string;
  readonly mutedDark: string;
  readonly border: string;
  readonly foregroundLight: string;
  readonly foregroundDark: string;
  readonly onSurface: string;
}

export const SEMANTIC_COLORS = {
  info: {
    base: '#3B82F6',
    accessibleSurface: '#1D4ED8',
    mutedLight: '#EFF6FF',
    mutedDark: '#101F38',
    border: '#1E40AF',
    foregroundLight: '#1D4ED8',
    foregroundDark: '#93C5FD',
    onSurface: '#FFFFFF',
  },
  success: {
    base: '#22C55E',
    accessibleSurface: '#15803D',
    mutedLight: '#F0FDF4',
    mutedDark: '#0E291A',
    border: '#166534',
    foregroundLight: '#15803D',
    foregroundDark: '#86EFAC',
    onSurface: '#FFFFFF',
  },
  warning: {
    base: '#F59E0B',
    accessibleSurface: '#B45309',
    mutedLight: '#FFFBEB',
    mutedDark: '#2C2009',
    border: '#92400E',
    foregroundLight: '#B45309',
    foregroundDark: '#FCD34D',
    onSurface: '#090A0E',
  },
  danger: {
    base: '#EF4444',
    accessibleSurface: '#DC2626',
    mutedLight: '#FEF2F2',
    mutedDark: '#2D1114',
    border: '#991B1B',
    foregroundLight: '#B91C1C',
    foregroundDark: '#FCA5A5',
    onSurface: '#FFFFFF',
  },
} as const satisfies Record<'info' | 'success' | 'warning' | 'danger', SemanticTone>;

/**
 * Legacy optional Obsidian preset (preserved per DESIGN_QUANTUI_SYSTEM §1.2,
 * never forced as the root ecosystem palette per ADR-030 #3).
 */
export const OBSIDIAN_PALETTE = {
  canvas: '#090A0E',
  panel: '#111318',
  panelElevated: '#161922',
  panelOverlay: '#1B1F2A',
  border: '#1C1F26',
  borderSubtle: '#151820',
  borderStrong: '#2A2F3B',
  quantOrange: '#FF7A00',
  textPrimary: '#F4F5F7',
  textSecondary: '#A1A6B2',
  textMuted: '#6C7280',
  textInverse: '#090A0E',
} as const;

/**
 * WCAG 2.1 contrast calculation utilities.
 */
const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function parseHexRgb(hex: string): readonly [number, number, number] {
  if (!HEX_COLOR_RE.test(hex)) {
    throw new RangeError(`Expected 6-digit hex color (#RRGGBB); received "${hex}"`);
  }
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return [r, g, b];
}

export function relativeLuminance(hex: string): number {
  const [r8, g8, b8] = parseHexRgb(hex);
  const linearize = (channel8: number): number => {
    const srgb = channel8 / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : Math.pow((srgb + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(r8) + 0.7152 * linearize(g8) + 0.0722 * linearize(b8);
}

export function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function meetsWcagAA(
  foregroundHex: string,
  backgroundHex: string,
  level: 'normal_text' | 'ui_graphic' = 'normal_text',
): boolean {
  const minRatio = level === 'normal_text' ? 4.5 : 3.0;
  return contrastRatio(foregroundHex, backgroundHex) >= minRatio;
}

/**
 * Full 20-Product Accent Signature Palette Table (DESIGN_QUANTUI_SYSTEM.md §5).
 */
export type QuantProductId =
  | 'quant-mail'
  | 'quant-id'
  | 'quant-zing'
  | 'quant-y'
  | 'quanti-drawer'
  | 'quant-chat'
  | 'quant-git'
  | 'quant-cooks'
  | 'quant-pay'
  | 'quant-drive'
  | 'quant-gram'
  | 'quantube'
  | 'quant-max'
  | 'quant-ads'
  | 'quant-admin'
  | 'quant-studio'
  | 'quant-browser'
  | 'quant-cloud'
  | 'quant-commerce'
  | 'quant-maps';

export interface QuantProductSignature {
  readonly id: QuantProductId;
  readonly displayName: string;
  readonly repos: readonly string[];
  readonly mobbinBenchmark: string;
  readonly defaultSurface: SurfaceMode;
  readonly supportedSurfaces: readonly SurfaceMode[];
  readonly density: DensityMode;
  readonly canvasLight: string;
  readonly panelLight: string;
  readonly canvasDark: string;
  readonly panelDark: string;
  readonly primaryLight: string;
  readonly primaryDark: string;
  /** Accessible foreground ink placed directly on primaryLight / primaryDark fills (>= 4.5:1) */
  readonly onPrimaryLight: '#FFFFFF' | '#090A0E';
  readonly onPrimaryDark: '#FFFFFF' | '#090A0E';
  /** Accessible accent text/icon hex on light/dark canvas (>= 4.5:1) */
  readonly accessibleTextLight: string;
  readonly accessibleTextDark: string;
  readonly secondaryLight: string;
  readonly secondaryDark: string;
  readonly onSecondaryLight: '#FFFFFF' | '#090A0E';
  readonly onSecondaryDark: '#FFFFFF' | '#090A0E';
  readonly accentName: string;
  readonly notes: string;
}

export const PRODUCT_ACCENT_SIGNATURES = {
  'quant-mail': {
    id: 'quant-mail',
    displayName: 'QuantMail',
    repos: ['quant-mail'],
    mobbinBenchmark: 'Outlook / Notion Mail',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'comfortable',
    canvasLight: '#FFFFFF',
    panelLight: '#F8FAFC',
    canvasDark: '#0D1017',
    panelDark: '#151923',
    primaryLight: '#0F6CBD',
    primaryDark: '#479EF5',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#0F6CBD',
    accessibleTextDark: '#479EF5',
    secondaryLight: '#107C10',
    secondaryDark: '#54B054',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Outlook Crisp Blue',
    notes: 'Light-first; tabular-nums timestamps & unread counts',
  },
  'quant-id': {
    id: 'quant-id',
    displayName: 'QuantID',
    repos: ['quant-mail'],
    mobbinBenchmark: 'Stripe Identity / Apple Auth',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'comfortable',
    canvasLight: '#F8FAFC',
    panelLight: '#FFFFFF',
    canvasDark: '#090A0E',
    panelDark: '#111318',
    primaryLight: '#2563EB',
    primaryDark: '#60A5FA',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#2563EB',
    accessibleTextDark: '#60A5FA',
    secondaryLight: '#16A34A',
    secondaryDark: '#4ADE80',
    onSecondaryLight: '#090A0E',
    onSecondaryDark: '#090A0E',
    accentName: 'Trust Cobalt',
    notes: 'Centered 440px card, zero third-party clutter, Passkey primary CTA',
  },
  'quant-zing': {
    id: 'quant-zing',
    displayName: 'QuantZing / QuantWave',
    repos: ['quant-zing'],
    mobbinBenchmark: 'X.com',
    defaultSurface: 'amoled',
    supportedSurfaces: ['amoled', 'dark', 'light'],
    density: 'immersive',
    canvasLight: '#FFFFFF',
    panelLight: '#F7F9F9',
    canvasDark: '#000000',
    panelDark: '#16181C',
    primaryLight: '#1D9BF0',
    primaryDark: '#1D9BF0',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#0C7ABF',
    accessibleTextDark: '#1D9BF0',
    secondaryLight: '#0F1419',
    secondaryDark: '#EFF3F4',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'X Electric Blue',
    notes: 'True AMOLED #000000 canvas + #2F3336 1px hairlines; zero orange (ADR-015); #00BA7C Rezing highlight',
  },
  'quant-y': {
    id: 'quant-y',
    displayName: 'Quanty',
    repos: ['quant-y'],
    mobbinBenchmark: 'Perplexity',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'comfortable',
    canvasLight: '#FAF9F6',
    panelLight: '#FFFFFF',
    canvasDark: '#0C0D10',
    panelDark: '#14161B',
    primaryLight: '#0F766E',
    primaryDark: '#2DD4BF',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#0F766E',
    accessibleTextDark: '#2DD4BF',
    secondaryLight: '#1D4ED8',
    secondaryDark: '#60A5FA',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Serene Research Teal',
    notes: 'Paper Light + Obsidian Dark; 720px reading stage, serif optional for Saved Pages',
  },
  'quanti-drawer': {
    id: 'quanti-drawer',
    displayName: 'Quanti AI Drawer',
    repos: ['@quant/ui-kit'],
    mobbinBenchmark: 'ChatGPT / Claude / Grok',
    defaultSurface: 'dark',
    supportedSurfaces: ['light', 'dark', 'amoled'],
    density: 'comfortable',
    canvasLight: '#FFFFFF',
    panelLight: '#F8FAFC',
    canvasDark: '#111318',
    panelDark: '#161922',
    primaryLight: '#4F46E5',
    primaryDark: '#818CF8',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#4F46E5',
    accessibleTextDark: '#818CF8',
    secondaryLight: '#B45309',
    secondaryDark: '#F59E0B',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Core Indigo',
    notes: 'Inherits host app canvas & accent; Crust/Mantle/Core badge uses Core Indigo; side drawer 380px desktop / bottom sheet mobile',
  },
  'quant-chat': {
    id: 'quant-chat',
    displayName: 'QuantChat',
    repos: ['quant-chat'],
    mobbinBenchmark: 'WeChat + Snapchat',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'amoled'],
    density: 'immersive',
    canvasLight: '#F7F8FA',
    panelLight: '#FFFFFF',
    canvasDark: '#000000',
    panelDark: '#14161A',
    primaryLight: '#07C160',
    primaryDark: '#22C55E',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#04783A',
    accessibleTextDark: '#22C55E',
    secondaryLight: '#FFFC00',
    secondaryDark: '#FFFC00',
    onSecondaryLight: '#090A0E',
    onSecondaryDark: '#090A0E',
    accentName: 'WeChat Emerald',
    notes: '4-tab bottom bar, sub-100ms list scroll, QR sheet; Snap Camera/Story #FFFC00 always pairs with #090A0E ink',
  },
  'quant-git': {
    id: 'quant-git',
    displayName: 'QuantGit + QuantDev',
    repos: ['quantgit', 'quant-dev'],
    mobbinBenchmark: 'GitHub Web + Mobile',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'compact',
    canvasLight: '#FFFFFF',
    panelLight: '#F6F8FA',
    canvasDark: '#0D1117',
    panelDark: '#161B22',
    primaryLight: '#0969DA',
    primaryDark: '#58A6FF',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#0969DA',
    accessibleTextDark: '#58A6FF',
    secondaryLight: '#1F883D',
    secondaryDark: '#238636',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#FFFFFF',
    accentName: 'GitHub Blue',
    notes: 'Compact density; JetBrains Mono diffs & SHAs with tabular-nums; #8250DF/#A371F7 Quant Code',
  },
  'quant-cooks': {
    id: 'quant-cooks',
    displayName: 'QuantCooks',
    repos: ['quant-cooks', 'quant-cooks-photo'],
    mobbinBenchmark: 'Higgsfield / DaVinci / Figma',
    defaultSurface: 'dark',
    supportedSurfaces: ['dark', 'light'],
    density: 'compact',
    canvasLight: '#FFFFFF',
    panelLight: '#F4F5F7',
    canvasDark: '#0B0D12',
    panelDark: '#141720',
    primaryLight: '#FF5C35',
    primaryDark: '#FF7854',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#C93B16',
    accessibleTextDark: '#FF7854',
    secondaryLight: '#0891B2',
    secondaryDark: '#22D3EE',
    onSecondaryLight: '#090A0E',
    onSecondaryDark: '#090A0E',
    accentName: 'Studio Coral',
    notes: 'Dark-First Pro Studio (Rust egui + web); compact inspectors + immersive canvas; tabular-nums timecode 00:01:24:12',
  },
  'quant-pay': {
    id: 'quant-pay',
    displayName: 'QuantPay',
    repos: ['quant-pay'],
    mobbinBenchmark: 'Razorpay / Stripe / GPay',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'compact',
    canvasLight: '#F6F8FB',
    panelLight: '#FFFFFF',
    canvasDark: '#0B0F17',
    panelDark: '#131A26',
    primaryLight: '#1D4ED8',
    primaryDark: '#3B82F6',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#1D4ED8',
    accessibleTextDark: '#60A5FA',
    secondaryLight: '#15803D',
    secondaryDark: '#22C55E',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Razorpay Royal Blue',
    notes: 'Light-First Bank Grade; strict tabular-nums INR formatting; Captured/Disputed/Failed always paired with icons',
  },
  'quant-drive': {
    id: 'quant-drive',
    displayName: 'QuantDrive + Docs + PIM',
    repos: ['quant-drive', 'quant-docs', 'quant-pim'],
    mobbinBenchmark: 'Google Drive / Notion / Fantastical',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'comfortable',
    canvasLight: '#FFFFFF',
    panelLight: '#F5F6F8',
    canvasDark: '#111318',
    panelDark: '#181B22',
    primaryLight: '#2563EB',
    primaryDark: '#60A5FA',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#2563EB',
    accessibleTextDark: '#60A5FA',
    secondaryLight: '#7C3AED',
    secondaryDark: '#A78BFA',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Drive Cobalt / Docs Teal / Calendar Orange',
    notes: 'Crisp Paper + Dark; unified file/doc/calendar top switcher; #0D9488 Docs, #EA580C Calendar, #7C3AED Yjs cursor',
  },
  'quant-gram': {
    id: 'quant-gram',
    displayName: 'QuantGram',
    repos: ['quant-gram'],
    mobbinBenchmark: 'Instagram / Reels',
    defaultSurface: 'amoled',
    supportedSurfaces: ['light', 'amoled'],
    density: 'immersive',
    canvasLight: '#FFFFFF',
    panelLight: '#FAFAFA',
    canvasDark: '#000000',
    panelDark: '#121212',
    primaryLight: '#E11D48',
    primaryDark: '#FB7185',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#E11D48',
    accessibleTextDark: '#FB7185',
    secondaryLight: '#B45309',
    secondaryDark: '#F59E0B',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Creator Rose',
    notes: 'Media-First Light + AMOLED Black; 9:16 edge-to-edge reels, minimal chrome',
  },
  quantube: {
    id: 'quantube',
    displayName: 'QuanTube',
    repos: ['quant-tube'],
    mobbinBenchmark: 'YouTube / Twitch',
    defaultSurface: 'dark',
    supportedSurfaces: ['light', 'dark'],
    density: 'immersive',
    canvasLight: '#FFFFFF',
    panelLight: '#F2F2F2',
    canvasDark: '#0F0F0F',
    panelDark: '#1F1F1F',
    primaryLight: '#DC2626',
    primaryDark: '#EF4444',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#DC2626',
    accessibleTextDark: '#F87171',
    secondaryLight: '#9333EA',
    secondaryDark: '#A855F7',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Broadcast Red',
    notes: 'Immersive watch stage + compact creator analytics (tabular-nums)',
  },
  'quant-max': {
    id: 'quant-max',
    displayName: 'QuantMax',
    repos: ['quant-max'],
    mobbinBenchmark: 'Roblox / Epic Hub',
    defaultSurface: 'dark',
    supportedSurfaces: ['dark', 'light'],
    density: 'immersive',
    canvasLight: '#F4F5F8',
    panelLight: '#FFFFFF',
    canvasDark: '#0E1016',
    panelDark: '#171A24',
    primaryLight: '#7C3AED',
    primaryDark: '#A78BFA',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#7C3AED',
    accessibleTextDark: '#A78BFA',
    secondaryLight: '#047857',
    secondaryDark: '#10B981',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Arcade Violet',
    notes: 'Arcade Dark + Light; immersive game cards + 44px touch gamepad/launch controls',
  },
  'quant-ads': {
    id: 'quant-ads',
    displayName: 'QuantAds',
    repos: ['quant-ads'],
    mobbinBenchmark: 'Google Ads / Meta Studio',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'compact',
    canvasLight: '#F8FAFC',
    panelLight: '#FFFFFF',
    canvasDark: '#0F1219',
    panelDark: '#171B24',
    primaryLight: '#0284C7',
    primaryDark: '#38BDF8',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#0369A1',
    accessibleTextDark: '#38BDF8',
    secondaryLight: '#15803D',
    secondaryDark: '#22C55E',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Campaign Sky',
    notes: 'Light-First Pro; tabular-nums spend, CPM, CTR, payout reconciliation',
  },
  'quant-admin': {
    id: 'quant-admin',
    displayName: 'QuantAdmin',
    repos: ['quant-admin'],
    mobbinBenchmark: 'Stripe Ops / Vanta / Datadog',
    defaultSurface: 'dark',
    supportedSurfaces: ['dark', 'light'],
    density: 'compact',
    canvasLight: '#F8FAFC',
    panelLight: '#FFFFFF',
    canvasDark: '#090B10',
    panelDark: '#11151E',
    primaryLight: '#D97706',
    primaryDark: '#F59E0B',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#B45309',
    accessibleTextDark: '#F59E0B',
    secondaryLight: '#DC2626',
    secondaryDark: '#EF4444',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Ops Amber',
    notes: 'High-Contrast Ops Dark; isolated Zero Trust ops domain ONLY (ADR-020); Four-Eyes Dual Approval cues',
  },
  'quant-studio': {
    id: 'quant-studio',
    displayName: 'QuantStudio / Store / Official',
    repos: ['quant-store', 'quant-studio'],
    mobbinBenchmark: 'Apple App Store Connect / Raycast Store',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'comfortable',
    canvasLight: '#FFFFFF',
    panelLight: '#F5F5F7',
    canvasDark: '#0C0E13',
    panelDark: '#141720',
    primaryLight: '#4F46E5',
    primaryDark: '#818CF8',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#4F46E5',
    accessibleTextDark: '#818CF8',
    secondaryLight: '#047857',
    secondaryDark: '#34D399',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Developer Indigo',
    notes: 'Clean Neutral + Dark; explicit QuantMini/MCP permission manifest cards',
  },
  'quant-browser': {
    id: 'quant-browser',
    displayName: 'QuantBrowser',
    repos: ['quant-browser'],
    mobbinBenchmark: 'Arc / Dia / Comet',
    defaultSurface: 'dark',
    supportedSurfaces: ['dark', 'light'],
    density: 'comfortable',
    canvasLight: '#F8F9FA',
    panelLight: '#FFFFFF',
    canvasDark: '#111318',
    panelDark: '#181B22',
    primaryLight: '#0EA5E9',
    primaryDark: '#38BDF8',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#0369A1',
    accessibleTextDark: '#38BDF8',
    secondaryLight: '#B45309',
    secondaryDark: '#F59E0B',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Navigator Cyan',
    notes: 'Translucent Adaptive (OS Mica/Vibrancy); persistent Agent Control Bar when active',
  },
  'quant-cloud': {
    id: 'quant-cloud',
    displayName: 'QuantCloud',
    repos: ['quant-cloud'],
    mobbinBenchmark: 'Vercel / Railway / Cloudflare',
    defaultSurface: 'dark',
    supportedSurfaces: ['light', 'dark'],
    density: 'compact',
    canvasLight: '#FFFFFF',
    panelLight: '#F8FAFC',
    canvasDark: '#090A0D',
    panelDark: '#111318',
    primaryLight: '#111827',
    primaryDark: '#F9FAFB',
    onPrimaryLight: '#FFFFFF',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#111827',
    accessibleTextDark: '#F9FAFB',
    secondaryLight: '#0369A1',
    secondaryDark: '#0EA5E9',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Monochrome Primary + Deploy Signal',
    notes: 'Sharp Monochrome + Signal; JetBrains Mono build logs & resource telemetry',
  },
  'quant-commerce': {
    id: 'quant-commerce',
    displayName: 'QuantCommerce / Sites / Flow',
    repos: ['quant-commerce', 'quant-sites', 'quant-flow'],
    mobbinBenchmark: 'Shopify / Framer / n8n',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'compact',
    canvasLight: '#F7F8FA',
    panelLight: '#FFFFFF',
    canvasDark: '#101218',
    panelDark: '#171A22',
    primaryLight: '#059669',
    primaryDark: '#34D399',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#047857',
    accessibleTextDark: '#34D399',
    secondaryLight: '#4F46E5',
    secondaryDark: '#818CF8',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Commerce Emerald / Sites Blue / Flow Orange',
    notes: 'Light-First + Dark; compact ops tables (Commerce), immersive canvas (Sites/Flow)',
  },
  'quant-maps': {
    id: 'quant-maps',
    displayName: 'QuantMaps / BI / Analytics',
    repos: ['quant-maps', 'quant-bi', 'quant-analytics'],
    mobbinBenchmark: 'Apple Maps / Superset / Plausible',
    defaultSurface: 'light',
    supportedSurfaces: ['light', 'dark'],
    density: 'compact',
    canvasLight: '#FFFFFF',
    panelLight: '#F8FAFC',
    canvasDark: '#0F131A',
    panelDark: '#161B24',
    primaryLight: '#0284C7',
    primaryDark: '#38BDF8',
    onPrimaryLight: '#090A0E',
    onPrimaryDark: '#090A0E',
    accessibleTextLight: '#0369A1',
    accessibleTextDark: '#38BDF8',
    secondaryLight: '#0F766E',
    secondaryDark: '#2DD4BF',
    onSecondaryLight: '#FFFFFF',
    onSecondaryDark: '#090A0E',
    accentName: 'Maps Sky / BI Indigo / Analytics Teal',
    notes: 'Map/Data Adaptive; mandatory bottom-left OSM attribution badge; tabular-nums metrics & routes',
  },
} as const satisfies Record<QuantProductId, QuantProductSignature>;

export const PRODUCT_ACCENT_LIST: readonly QuantProductSignature[] =
  Object.values(PRODUCT_ACCENT_SIGNATURES);

export function getProductSignature(productId: QuantProductId): QuantProductSignature {
  return PRODUCT_ACCENT_SIGNATURES[productId];
}

export interface ResolvedProductTheme {
  readonly product: QuantProductSignature;
  readonly mode: SurfaceMode;
  readonly surface: SurfacePalette;
  readonly density: DensityPreset;
  readonly accent: string;
  readonly onAccent: '#FFFFFF' | '#090A0E';
  readonly accentText: string;
  readonly secondary: string;
  readonly onSecondary: '#FFFFFF' | '#090A0E';
  readonly motion: typeof MOTION;
  readonly typography: typeof TYPOGRAPHY;
  readonly spacing: typeof SPACING;
  readonly radii: typeof RADII;
  readonly zIndex: typeof Z_INDEX;
}

export function resolveProductTheme(
  productId: QuantProductId,
  mode?: SurfaceMode,
): ResolvedProductTheme {
  const product = getProductSignature(productId);
  const resolvedMode = mode ?? product.defaultSurface;
  const baseSurface = SURFACE_MODES[resolvedMode];

  const surface: SurfacePalette =
    resolvedMode === 'light'
      ? {
          ...baseSurface,
          canvas: product.canvasLight,
          panel: product.panelLight,
        }
      : resolvedMode === 'amoled'
        ? {
            ...baseSurface,
            canvas: '#000000',
            panel: product.panelDark,
          }
        : {
            ...baseSurface,
            canvas: product.canvasDark,
            panel: product.panelDark,
          };

  const isLight = resolvedMode === 'light';

  return {
    product,
    mode: resolvedMode,
    surface,
    density: DENSITY_PRESETS[product.density],
    accent: isLight ? product.primaryLight : product.primaryDark,
    onAccent: isLight ? product.onPrimaryLight : product.onPrimaryDark,
    accentText: isLight ? product.accessibleTextLight : product.accessibleTextDark,
    secondary: isLight ? product.secondaryLight : product.secondaryDark,
    onSecondary: isLight ? product.onSecondaryLight : product.onSecondaryDark,
    motion: MOTION,
    typography: TYPOGRAPHY,
    spacing: SPACING,
    radii: RADII,
    zIndex: Z_INDEX,
  };
}

function toKebab(key: string): string {
  return key
    .replace(/\./g, '_')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

export function getUiKitCssVariablesMap(
  productId: QuantProductId,
  mode?: SurfaceMode,
  prefix = 'qui',
): Record<string, string> {
  const cleanPrefix = prefix.replace(/^-+/, '') || 'qui';
  const theme = resolveProductTheme(productId, mode);
  const vars: Record<string, string> = {};

  vars[`--${cleanPrefix}-product`] = theme.product.id;
  vars[`--${cleanPrefix}-surface-mode`] = theme.mode;
  vars[`--${cleanPrefix}-density`] = theme.density.mode;

  vars[`--${cleanPrefix}-canvas`] = theme.surface.canvas;
  vars[`--${cleanPrefix}-canvas-subtle`] = theme.surface.canvasSubtle;
  vars[`--${cleanPrefix}-panel`] = theme.surface.panel;
  vars[`--${cleanPrefix}-panel-elevated`] = theme.surface.panelElevated;
  vars[`--${cleanPrefix}-panel-overlay`] = theme.surface.panelOverlay;
  vars[`--${cleanPrefix}-border`] = theme.surface.border;
  vars[`--${cleanPrefix}-border-subtle`] = theme.surface.borderSubtle;
  vars[`--${cleanPrefix}-border-strong`] = theme.surface.borderStrong;
  vars[`--${cleanPrefix}-text-primary`] = theme.surface.textPrimary;
  vars[`--${cleanPrefix}-text-secondary`] = theme.surface.textSecondary;
  vars[`--${cleanPrefix}-text-muted`] = theme.surface.textMuted;
  vars[`--${cleanPrefix}-text-inverse`] = theme.surface.textInverse;

  vars[`--${cleanPrefix}-accent`] = theme.accent;
  vars[`--${cleanPrefix}-on-accent`] = theme.onAccent;
  vars[`--${cleanPrefix}-accent-text`] = theme.accentText;
  vars[`--${cleanPrefix}-secondary`] = theme.secondary;
  vars[`--${cleanPrefix}-on-secondary`] = theme.onSecondary;

  for (const [key, value] of Object.entries(SPACING)) {
    vars[`--${cleanPrefix}-space-${toKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(RADII)) {
    vars[`--${cleanPrefix}-radius-${toKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(Z_INDEX)) {
    vars[`--${cleanPrefix}-z-${toKebab(key)}`] = String(value);
  }
  for (const [key, value] of Object.entries(MOTION.easing)) {
    vars[`--${cleanPrefix}-ease-${toKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(MOTION.durationMs)) {
    vars[`--${cleanPrefix}-duration-${toKebab(key)}`] = `${value}ms`;
  }
  for (const [key, value] of Object.entries(TYPOGRAPHY.fontFamily)) {
    vars[`--${cleanPrefix}-font-${toKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(TYPOGRAPHY.fontSize)) {
    vars[`--${cleanPrefix}-text-${toKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(TYPOGRAPHY.lineHeight)) {
    vars[`--${cleanPrefix}-leading-${toKebab(key)}`] = value;
  }

  return vars;
}

export function generateUiKitCss(
  productId: QuantProductId,
  options: { readonly mode?: SurfaceMode; readonly selector?: string; readonly prefix?: string } = {},
): string {
  const selector = options.selector ?? ':root';
  const vars = getUiKitCssVariablesMap(productId, options.mode, options.prefix ?? 'qui');
  const declarations = Object.entries(vars)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n');
  return `${selector} {\n${declarations}\n}\n\n${TABULAR_NUMS_CSS_RULE}`;
}

export function exportTokensPayload() {
  return {
    version: '3.0.0',
    hitTargetMinPx: HIT_TARGET_MIN_PX,
    androidHitTargetMinDp: ANDROID_HIT_TARGET_MIN_DP,
    mobileInputMinFontPx: MOBILE_INPUT_MIN_FONT_PX,
    spacingPx: SPACING_PX,
    spacing: SPACING,
    densityPresets: DENSITY_PRESETS,
    radiiPx: RADII_PX,
    radii: RADII,
    zIndex: Z_INDEX,
    motion: MOTION,
    typography: TYPOGRAPHY,
    surfaces: SURFACE_MODES,
    semantic: SEMANTIC_COLORS,
    products: PRODUCT_ACCENT_SIGNATURES,
  } as const;
}
