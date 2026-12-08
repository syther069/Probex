import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Probex rename, part 1 (approach A): people see "Probex"; internal identifiers keep their old names.
 * This test fails if a visible "ArcSignal" (or old-style "ARC Network" wording) returns to the app code.
 * Comment lines are ignored. Identifiers are ignored by shape: ARCSIGNAL_*, ArcSignalFoo, isArcSignal.
 */

const ROOT = path.resolve(import.meta.dirname, '../..');
const SCAN_DIRS = ['src/app', 'src/components', 'src/lib'];

/**
 * Strings that must stay "ArcSignal". Each is committed on chain (hashed into a market's terms) or is a
 * contract name, so changing it would break existing markets. Removed from a line before it is scanned.
 */
const ALLOWED_LITERALS = [
  "protocol: 'ArcSignal V2'", // hashed into termsHash (generate route, x-intents-publish)
  "protocol: 'ArcSignal V2 external-market mirror'", // hashed into termsHash (externalSettlement)
  "rule: 'ArcSignal records this source as evidence.", // hashed into termsHash (externalSettlement)
  "settlementModel: 'ArcSignal V2 external-source commitment plus optimistic oracle settlement'", // market data
  'ArcSignal.sol', // contract file name shown in the docs
  '(ArcSignal|Probex) V2 market 0x', // matches placeholder questions already stored for old markets
];

const VISIBLE_NAME = /(?<![A-Za-z0-9_])Arc ?Signal(?![A-Za-z0-9_-])/g;
const OLD_ARC_WORDING = /\bARC (Network|Testnet|Mainnet)\b/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

function scan(pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const rel of SCAN_DIRS) {
    for (const file of walk(path.join(ROOT, rel))) {
      let inBlock = false;
      readFileSync(file, 'utf8').split('\n').forEach((raw, i) => {
        const line = raw.trim();
        if (inBlock) { if (line.includes('*/')) inBlock = false; return; }
        if (line.startsWith('/*')) { if (!line.includes('*/')) inBlock = true; return; }
        if (line.startsWith('//') || line.startsWith('*')) return;
        let text = raw;
        for (const lit of ALLOWED_LITERALS) text = text.split(lit).join('');
        pattern.lastIndex = 0;
        if (pattern.test(text)) hits.push(`${path.relative(ROOT, file)}:${i + 1}: ${raw.trim().slice(0, 120)}`);
      });
    }
  }
  return hits;
}

describe('brand guard', () => {
  it('has no visible "ArcSignal" in src/app, src/components or src/lib', () => {
    expect(scan(VISIBLE_NAME)).toEqual([]);
  });

  it('has no old "ARC Network" style wording', () => {
    expect(scan(OLD_ARC_WORDING)).toEqual([]);
  });

  it('shows the Arc trademark attribution in the footer', () => {
    const footer = readFileSync(path.join(ROOT, 'src/components/layout/Footer.tsx'), 'utf8');
    expect(footer).toContain('Arc is a trademark of Circle Internet Group, Inc. and/or its affiliates.');
  });
});
