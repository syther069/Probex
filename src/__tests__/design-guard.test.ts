import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { BRAND_ASSET_FILES, scanLegacyStyling } from '@/lib/design/guard-scan';
import { LEGACY_ALLOWLIST } from '@/lib/design/legacy-allowlist';

const root = path.resolve(import.meta.dirname, '../..');

describe('design migration guard', () => {
  const violations = scanLegacyStyling(root);

  it('no legacy styling outside the allowlist', () => {
    const allowed = new Set(LEGACY_ALLOWLIST);
    const offending = violations
      .filter(v => !allowed.has(v.file))
      .map(v => `${v.file}:${v.line} ${v.match}`);
    expect(offending).toEqual([]);
  });

  it('allowlist is empty: the legacy theme is gone', () => {
    expect(LEGACY_ALLOWLIST.length).toBe(0);
  });

  it('allowlist has no stale entries', () => {
    const withViolations = new Set(violations.map(v => v.file));
    const stale = LEGACY_ALLOWLIST.filter(file => !existsSync(path.join(root, file)) || !withViolations.has(file));
    expect(stale).toEqual([]);
  });

  it('flags hex colors, legacy token classes and legacy helpers', () => {
    const sample = [
      "className='text-[#ddb7ff] bg-surface-container'",
      "<span className='material-symbols-outlined'>",
      "className='bg-page text-ink border-rule text-on-yes bg-cta text-on-cta text-on-ai'",
    ].join('\n');
    const found = scanLegacyStyling(root, { 'virtual.tsx': sample }).filter(v => v.file === 'virtual.tsx');
    expect(found.map(v => v.match)).toEqual(['#ddb7ff', 'bg-surface-container', 'material-symbols']);
  });

  it("flags Tailwind's default colour palette, which ignores the light and dark roles", () => {
    const sample = "className='text-amber-200 bg-zinc-900/50 border-emerald-500/30 text-slate-400 text-warning bg-yes/10'";
    const found = scanLegacyStyling(root, { 'virtual.tsx': sample }).filter(v => v.file === 'virtual.tsx');
    expect(found.map(v => v.match)).toEqual(['text-amber-200', 'bg-zinc-900', 'border-emerald-500', 'text-slate-400']);
  });

  it('exempts only third-party brand marks, and they exist', () => {
    expect(BRAND_ASSET_FILES).toEqual(['src/components/wallet/WalletIcons.tsx']);
    for (const file of BRAND_ASSET_FILES) expect(existsSync(path.join(root, file))).toBe(true);
    expect(violations.some(v => BRAND_ASSET_FILES.includes(v.file))).toBe(false);
  });
});
