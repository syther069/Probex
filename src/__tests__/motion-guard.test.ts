import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** Moving something by its width or place makes the browser lay out the page again for every picture. `transform` does not. */
it('nothing moves by width, height or place, except the sidebar', () => {
  const files = (readdirSync('src', { recursive: true }) as string[]).map((f) => `src/${f.replace(/\\/g, '/')}`).filter((f) => /\.(?:css|tsx)$/.test(f) && !f.includes('__tests__'));
  const found: string[] = [];
  for (const file of files) {
    const code = readFileSync(file, 'utf8');
    for (const [line] of code.matchAll(/transition-\[[^\]]*\b(?:width|height|left|top|padding)\b[^\]]*\]|transition:[^;}]*\b(?:width|height|left|top|padding[\w-]*) [.\d]/g)) found.push(`${file}: ${line.slice(0, 40)}`);
    for (const [, frames] of code.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^{}]*\})*)/g)) if (/(?:^|[{;\s])(?:left|top|width|height|margin|padding)[\w-]*:/.test(frames)) found.push(`${file}: keyframes`);
  }
  expect(found.sort()).toEqual(['src/app/globals.css: transition: padding-left 3', 'src/components/layout/AppSidebar.tsx: transition-[width]']);
});
