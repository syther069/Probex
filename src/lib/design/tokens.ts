/**
 * Probex design tokens: the single source of truth for color.
 * globals.css emits these as CSS variables; tailwind.config.ts exposes them as classes.
 * Four brand colors only. Every other shade is a blend of two of them, so nothing here adds a new hue.
 */
export const BRAND = {
  canopy: '#0A1F17',
  moss: '#2A4A3A',
  mint: '#B8D8C8',
  cream: '#F2EFE6',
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

const { canopy, moss, mint, cream } = BRAND;

const darkPanel = mix(moss, canopy, 0.3);
const lightPanel = mix(mint, cream, 0.15);
const darkNo = mix(cream, moss, 0.55);
const lightNo = mix(moss, cream, 0.8);

export const ROLES: Record<ThemeMode, Record<RoleName, string>> = {
  dark: {
    page: canopy,
    panel: darkPanel,
    sunken: mix(moss, canopy, 0.15),
    rule: mix(moss, canopy, 0.75),
    'rule-strong': moss,
    ink: cream,
    'ink-2': mix(mint, canopy, 0.82),
    'ink-3': mix(mint, canopy, 0.67),
    cta: mint,
    'on-cta': canopy,
    yes: mint,
    'yes-subtle': mix(mint, darkPanel, 0.14),
    'on-yes': canopy,
    no: darkNo,
    'no-subtle': mix(cream, darkPanel, 0.08),
    'on-no': canopy,
    ai: mint,
    'ai-subtle': mix(mint, darkPanel, 0.14),
    'on-ai': canopy,
    mark: mint,
    select: moss,
    success: mint,
    warning: cream,
    danger: cream,
    info: mix(mint, canopy, 0.82),
  },
  light: {
    page: cream,
    panel: lightPanel,
    sunken: mix(mint, cream, 0.35),
    rule: mix(moss, cream, 0.16),
    'rule-strong': mix(moss, cream, 0.3),
    ink: canopy,
    'ink-2': moss,
    'ink-3': mix(moss, cream, 0.85),
    cta: canopy,
    'on-cta': cream,
    yes: canopy,
    'yes-subtle': mix(mint, lightPanel, 0.5),
    'on-yes': cream,
    no: lightNo,
    'no-subtle': mix(moss, lightPanel, 0.08),
    'on-no': cream,
    ai: moss,
    'ai-subtle': mix(mint, lightPanel, 0.5),
    'on-ai': cream,
    mark: moss,
    select: mix(mint, cream, 0.6),
    success: moss,
    warning: canopy,
    danger: canopy,
    info: moss,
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
