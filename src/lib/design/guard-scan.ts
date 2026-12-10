import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export interface LegacyViolation {
  file: string;
  line: number;
  match: string;
}

const SCAN_DIRS = ['src/app', 'src/components'];

/** Files that draw third-party brand marks in their own colors. Never add Probex UI here. */
export const BRAND_ASSET_FILES: readonly string[] = ['src/components/wallet/WalletIcons.tsx'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.css']);

const PATTERNS: RegExp[] = [
  /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/g,
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide|placeholder|shadow)-(?:primary|secondary|tertiary|surface(?:-[\w-]+)?|on-(?!(?:cta|yes|no|ai)\b)[\w-]+|outline(?:-variant)?|error(?:-container)?|inverse-[\w-]+|background(?:-deep)?|text-muted|text-vibrant|border-subtle|code-highlight)\b/g,
  // Tailwind's default palette is the same in light and dark, so it breaks one of the two themes.
  /\b(?:bg|text|border|ring|fill|stroke|from|to|via|outline|divide|placeholder|shadow|decoration)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}\b/g,
  /material-symbols|font-hanken|font-jetbrains|font-display|glass-card|glass-panel|mesh-gradient|network-mesh|tradingDesign/g,
];

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXTENSIONS.has(path.extname(name))) out.push(full);
  }
}

function scanText(file: string, text: string): LegacyViolation[] {
  const found: LegacyViolation[] = [];
  text.split(/\r?\n/).forEach((content, index) => {
    const hits: { at: number; match: string }[] = [];
    for (const pattern of PATTERNS) {
      for (const m of content.matchAll(pattern)) hits.push({ at: m.index ?? 0, match: m[0] });
    }
    hits.sort((a, b) => a.at - b.at).forEach(h => found.push({ file, line: index + 1, match: h.match }));
  });
  return found;
}

/** Lists legacy colors and classes in src/app and src/components; `extra` adds virtual files (for tests). */
export function scanLegacyStyling(root: string, extra: Record<string, string> = {}): LegacyViolation[] {
  const files: string[] = [];
  for (const dir of SCAN_DIRS) walk(path.join(root, dir), files);
  const results = files.flatMap(full => {
    const rel = path.relative(root, full).split(path.sep).join('/');
    return BRAND_ASSET_FILES.includes(rel) ? [] : scanText(rel, readFileSync(full, 'utf8'));
  });
  for (const [file, text] of Object.entries(extra)) results.push(...scanText(file, text));
  return results;
}
