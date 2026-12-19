/**
 * Probex design tokens: the single source of truth for color.
 * globals.css emits these as CSS variables; tailwind.config.ts exposes them as classes.
 * Brand palette carried over from Notara. Gold is reserved for AI (and the logo).
 */
export const BRAND = {
  canopy: '#0A1F17',
  moss: '#2A4A3A',
  mint: '#B8D8C8',
  cream: '#F2EFE6',
  ink: '#0E0E0C',
  gold: '#C8A96A',
} as const;

export const ROLE_NAMES = [
  'page', 'panel', 'sunken', 'rule', 'rule-strong',
  'ink', 'ink-2', 'ink-3',
  'cta', 'on-cta',
  'yes', 'yes-subtle', 'on-yes',
  'no', 'no-subtle', 'on-no',
  'ai', 'ai-subtle', 'on-ai',
  'mark', 'select',
  'success', 'warning', 'danger', 'info',
] as const;

export type RoleName = (typeof ROLE_NAMES)[number];
export type ThemeMode = 'light' | 'dark';

function mix(fg: string, bg: string, amount: number): string {
  const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const a = channels(fg);
  const b = channels(bg);
  return `#${a.map((c, i) => Math.round(c * amount + b[i] * (1 - amount)).toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

const darkPanel = '#11291F';
const lightPanel = '#FFFFFF';

export const ROLES: Record<ThemeMode, Record<RoleName, string>> = {
  dark: {
    page: BRAND.canopy,
    panel: darkPanel,
    sunken: '#0D241B',
    rule: '#24402F',
    'rule-strong': BRAND.moss,
    ink: '#EEF2EE',
    'ink-2': '#A9BDB2',
    'ink-3': '#7E968A',
    cta: BRAND.mint,
    'on-cta': BRAND.canopy,
    yes: '#4CC38A',
    'yes-subtle': mix('#4CC38A', darkPanel, 0.14),
    'on-yes': '#062015',
    no: '#E5735F',
    'no-subtle': mix('#E5735F', darkPanel, 0.14),
    'on-no': '#2A0D07',
    ai: BRAND.gold,
    'ai-subtle': mix(BRAND.gold, darkPanel, 0.14),
    'on-ai': '#1E1708',
    mark: BRAND.mint,
    select: BRAND.moss,
    success: '#8FCFA8',
    warning: '#E3B55B',
    danger: '#F08A7B',
    info: '#8FB7D9',
  },
  light: {
    page: BRAND.cream,
    panel: lightPanel,
    sunken: '#E9E5DA',
    rule: '#DAD5C8',
    'rule-strong': '#C7C1B2',
    ink: BRAND.ink,
    'ink-2': '#4B4A44',
    'ink-3': '#6F6C63',
    cta: BRAND.canopy,
    'on-cta': BRAND.cream,
    yes: '#1A7350',
    'yes-subtle': mix('#1A7350', lightPanel, 0.1),
    'on-yes': '#FFFFFF',
    no: '#B8452F',
    'no-subtle': mix('#B8452F', lightPanel, 0.1),
    'on-no': '#FFFFFF',
    ai: '#7D5F22',
    'ai-subtle': mix(BRAND.gold, lightPanel, 0.18),
    'on-ai': '#FFFFFF',
    mark: BRAND.moss,
    select: '#E3EDE6',
    success: '#2E6B4F',
    warning: '#8A5A12',
    danger: '#A33A2A',
    info: '#2F5F8A',
  },
};

/** "#0A1F17" -> "10 31 23", the channel format Tailwind's <alpha-value> needs. */
export function toChannels(hex: string): string {
  return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(' ');
}

/** CSS custom-property declarations for one mode, for globals.css and tests. */
export function cssVariables(mode: ThemeMode): string {
  return ROLE_NAMES.map(role => `--c-${role}: ${toChannels(ROLES[mode][role])};`).join('\n  ');
}
