/**
 * QuantOS v3.0 — Luxury Industrial Obsidian Design System Tokens
 *
 * Canonical palette, semantic colors, typography (including Indic scripts),
 * spacing, radii, shadows, motion, and CSS custom properties generator.
 */

export const OBSIDIAN_PALETTE = {
  /** Primary deep obsidian viewport canvas */
  canvas: '#090A0E',
  /** Primary elevated surface / panel */
  panel: '#111318',
  /** Secondary raised surface (cards, drawers, dropdowns) */
  panelElevated: '#161922',
  /** Overlay / modal / popover surface */
  panelOverlay: '#1B1F2A',
  /** Hairline structural border */
  border: '#1C1F26',
  /** Ultra-subtle divider for dense industrial tables/lists */
  borderSubtle: '#151820',
  /** Focused or high-emphasis interactive border */
  borderStrong: '#2A2F3B',
  /** Quant Orange — flagship brand accent */
  quantOrange: '#FF7A00',
  /** Quant Orange hover state */
  quantOrangeHover: '#FF8F29',
  /** Quant Orange active/pressed state */
  quantOrangePressed: '#E06800',
  /** Low-luminance tinted badge/chip background */
  quantOrangeMuted: '#2B1808',
  /** Focus ring & industrial aura glow */
  quantOrangeGlow: 'rgba(255, 122, 0, 0.24)',
  /** Primary high-contrast foreground text */
  textPrimary: '#F4F5F7',
  /** Secondary UI label text */
  textSecondary: '#A1A6B2',
  /** Muted metadata & timestamp text */
  textMuted: '#6C7280',
  /** Dark foreground placed atop Quant Orange or bright fills */
  textInverse: '#090A0E',
} as const;

export const BRAND_SCALE = {
  50: '#FFF5EB',
  100: '#FFE6CC',
  200: '#FFCA99',
  300: '#FFA85C',
  400: '#FF8F29',
  500: '#FF7A00',
  600: '#E06800',
  700: '#B85300',
  800: '#5C2A04',
  900: '#2B1808',
  950: '#170C04',
} as const;

export const NEUTRAL_SCALE = {
  50: '#F4F5F7',
  100: '#E3E5EB',
  200: '#C5C9D4',
  300: '#A1A6B2',
  400: '#828896',
  500: '#6C7280',
  600: '#494E5A',
  700: '#2A2F3B',
  800: '#1C1F26',
  850: '#161922',
  900: '#111318',
  950: '#090A0E',
} as const;

export interface SemanticTone {
  readonly base: string;
  readonly accessibleSurface: string;
  readonly muted: string;
  readonly border: string;
  readonly foreground: string;
  readonly onSurface: string;
}

export const SEMANTIC_COLORS = {
  success: {
    base: '#22C55E',
    accessibleSurface: '#15803D',
    muted: '#0E291A',
    border: '#166534',
    foreground: '#86EFAC',
    onSurface: '#FFFFFF',
  },
  warning: {
    base: '#F59E0B',
    accessibleSurface: '#B45309',
    muted: '#2C2009',
    border: '#92400E',
    foreground: '#FCD34D',
    onSurface: '#090A0E',
  },
  danger: {
    base: '#EF4444',
    /** AA-compliant destructive fill for white labels (>= 4.8:1 contrast) */
    accessibleSurface: '#DC2626',
    muted: '#2D1114',
    border: '#991B1B',
    foreground: '#FCA5A5',
    onSurface: '#FFFFFF',
  },
  info: {
    base: '#3B82F6',
    accessibleSurface: '#1D4ED8',
    muted: '#101F38',
    border: '#1E40AF',
    foreground: '#93C5FD',
    onSurface: '#FFFFFF',
  },
} as const satisfies Record<string, SemanticTone>;

export const TYPOGRAPHY = {
  fontFamily: {
    display: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    body: "'Inter', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
    mono: "'JetBrains Mono', 'Fira Code', 'Cascadia Code', 'SF Mono', monospace",
    indic: "'Noto Sans Devanagari', 'Inter', system-ui, sans-serif",
    devanagari: "'Noto Sans Devanagari', 'Inter', system-ui, sans-serif",
    tamil: "'Noto Sans Tamil', 'Inter', system-ui, sans-serif",
    bengali: "'Noto Sans Bengali', 'Inter', system-ui, sans-serif",
    telugu: "'Noto Sans Telugu', 'Inter', system-ui, sans-serif",
    gujarati: "'Noto Sans Gujarati', 'Inter', system-ui, sans-serif",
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
    '4xl': '2.25rem',
    '5xl': '3rem',
    '6xl': '3.75rem',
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
    '4xl': '2.5rem',
    '5xl': '3.5rem',
    '6xl': '4.5rem',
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

export const SPACING = {
  '0': '0px',
  '0.5': '2px',
  '1': '4px',
  '1.5': '6px',
  '2': '8px',
  '2.5': '10px',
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
} as const;

export const SHADOWS = {
  none: 'none',
  sm: '0 1px 2px rgba(0, 0, 0, 0.45)',
  md: '0 4px 12px rgba(0, 0, 0, 0.55)',
  lg: '0 12px 32px rgba(0, 0, 0, 0.65)',
  focusOrange: '0 0 0 2px #090A0E, 0 0 0 4px #FF7A00',
  industrialBevel: 'inset 0 1px 0 rgba(255, 255, 255, 0.04), 0 8px 24px rgba(0, 0, 0, 0.5)',
} as const;

export const MOTION = {
  easing: {
    standard: 'cubic-bezier(0.2, 0, 0, 1)',
    decelerate: 'cubic-bezier(0, 0, 0.2, 1)',
    accelerate: 'cubic-bezier(0.4, 0, 1, 1)',
    spring: 'cubic-bezier(0.22, 1, 0.36, 1)',
  },
  durationMs: {
    instant: 60,
    fast: 120,
    normal: 200,
    moderate: 300,
    slow: 450,
  },
} as const;

export const DESIGN_TOKENS = {
  theme: 'luxury-industrial-obsidian',
  palette: OBSIDIAN_PALETTE,
  brand: BRAND_SCALE,
  neutral: NEUTRAL_SCALE,
  semantic: SEMANTIC_COLORS,
  typography: TYPOGRAPHY,
  spacing: SPACING,
  radii: RADII,
  shadows: SHADOWS,
  motion: MOTION,
} as const;

export type DesignTokens = typeof DESIGN_TOKENS;

export interface CssGeneratorOptions {
  /** CSS selector wrapping custom properties (default: `:root`) */
  selector?: string;
  /** Custom property namespace prefix without leading dashes (default: `quant`) */
  prefix?: string;
}

function toKebab(key: string): string {
  return key
    .replace(/\./g, '_')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

/**
 * Return a flat map of CSS custom property names (`--quant-...`) to values.
 */
export function getCssVariablesMap(prefix = 'quant'): Record<string, string> {
  const cleanPrefix = prefix.replace(/^-+/, '') || 'quant';
  const vars: Record<string, string> = {};

  for (const [key, value] of Object.entries(OBSIDIAN_PALETTE)) {
    vars[`--${cleanPrefix}-${toKebab(key)}`] = value;
  }

  for (const [shade, value] of Object.entries(BRAND_SCALE)) {
    vars[`--${cleanPrefix}-brand-${shade}`] = value;
  }

  for (const [shade, value] of Object.entries(NEUTRAL_SCALE)) {
    vars[`--${cleanPrefix}-neutral-${shade}`] = value;
  }

  for (const [toneName, tone] of Object.entries(SEMANTIC_COLORS)) {
    for (const [slot, value] of Object.entries(tone)) {
      vars[`--${cleanPrefix}-${toneName}-${toKebab(slot)}`] = value;
    }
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
  for (const [key, value] of Object.entries(TYPOGRAPHY.fontWeight)) {
    vars[`--${cleanPrefix}-weight-${toKebab(key)}`] = String(value);
  }
  for (const [key, value] of Object.entries(TYPOGRAPHY.letterSpacing)) {
    vars[`--${cleanPrefix}-tracking-${toKebab(key)}`] = value;
  }

  for (const [key, value] of Object.entries(SPACING)) {
    vars[`--${cleanPrefix}-space-${toKebab(key)}`] = value;
  }

  for (const [key, value] of Object.entries(RADII)) {
    vars[`--${cleanPrefix}-radius-${toKebab(key)}`] = value;
  }

  for (const [key, value] of Object.entries(SHADOWS)) {
    vars[`--${cleanPrefix}-shadow-${toKebab(key)}`] = value;
  }

  for (const [key, value] of Object.entries(MOTION.easing)) {
    vars[`--${cleanPrefix}-ease-${toKebab(key)}`] = value;
  }
  for (const [key, value] of Object.entries(MOTION.durationMs)) {
    vars[`--${cleanPrefix}-duration-${toKebab(key)}`] = `${value}ms`;
  }

  return vars;
}

/**
 * Generate a complete CSS stylesheet block of QuantOS Luxury Industrial Obsidian
 * custom properties.
 */
export function generateCssCustomProperties(options: CssGeneratorOptions = {}): string {
  const selector = options.selector ?? ':root';
  const vars = getCssVariablesMap(options.prefix ?? 'quant');
  const declarations = Object.entries(vars)
    .map(([name, value]) => `  ${name}: ${value};`)
    .join('\n');

  return `${selector} {\n${declarations}\n}`;
}
