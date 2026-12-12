import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BRAND, ROLES, ROLE_NAMES, cssVariables, type RoleName } from '@/lib/design/tokens';
import { contrastRatio } from '@/lib/design/contrast';

const css = readFileSync(path.resolve(import.meta.dirname, '../app/globals.css'), 'utf8');

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} block missing`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf('}', start));
}

describe('design tokens', () => {
  it('is exactly the four brand colors', () => {
    expect(BRAND).toEqual({
      canopy: '#0A1F17', moss: '#2A4A3A', mint: '#B8D8C8', cream: '#F2EFE6',
    });
  });

  it('uses the brand colors for the pages and primary roles', () => {
    expect(ROLES.dark.page).toBe(BRAND.canopy);
    expect(ROLES.light.page).toBe(BRAND.cream);
    expect(ROLES.dark.ai).toBe(BRAND.mint);
    expect(ROLES.dark.cta).toBe(BRAND.mint);
  });

  for (const mode of ['light', 'dark'] as const) {
    describe(`${mode} mode contrast`, () => {
      const r = ROLES[mode];
      const ratio = (a: RoleName, b: RoleName) => contrastRatio(r[a], r[b]);

      it('body text is at least 7:1 on the page', () => {
        expect(ratio('ink', 'page')).toBeGreaterThanOrEqual(7);
      });

      it('secondary text and role colors are AA on page and panel', () => {
        for (const fg of ['ink-2', 'ai', 'yes', 'no'] as const) {
          for (const bg of ['page', 'panel'] as const) {
            expect(ratio(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(ratio('ink-3', 'panel')).toBeGreaterThanOrEqual(4.5);
      });

      it('text on solid fills is AA', () => {
        expect(ratio('on-yes', 'yes')).toBeGreaterThanOrEqual(4.5);
        expect(ratio('on-no', 'no')).toBeGreaterThanOrEqual(4.5);
        expect(ratio('on-cta', 'cta')).toBeGreaterThanOrEqual(4.5);
      });
    });
  }

  it('emits a CSS variable for every role in both modes', () => {
    const light = block(':root');
    const dark = block('.dark');
    for (const role of ROLE_NAMES) {
      expect(light, `light --c-${role}`).toContain(`--c-${role}:`);
      expect(dark, `dark --c-${role}`).toContain(`--c-${role}:`);
    }
  });

  it('writes no color into tokens.ts beyond the four', () => {
    const source = readFileSync(path.resolve(import.meta.dirname, '../lib/design/tokens.ts'), 'utf8');
    const literals = [...source.matchAll(/'(#[0-9a-fA-F]{3,8})'/g)].map(m => m[1]);
    expect(literals).toEqual(Object.values(BRAND));
  });

  it('keeps globals.css in step with the tokens', () => {
    const flat = (text: string) => text.replace(/\r?\n\s*/g, '\n');
    expect(flat(block(':root'))).toContain(flat(cssVariables('light')));
    expect(flat(block('.dark'))).toContain(flat(cssVariables('dark')));
  });

  it('computes WCAG contrast', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 1);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBeCloseTo(1, 5);
  });
});
