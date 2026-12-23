import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Circle SDK (`@circle-fin/modular-wallets-core`, about 210 KB gzip with its own copy of viem) must not ship in a
 * page's first download. It reaches the browser only through `src/lib/account/circle.ts`, which app code loads with
 * `import()` (see `src/lib/account/sdk.ts`). A static value import of either one anywhere in the app puts the SDK
 * back into every page, because the root layout renders the account provider. Type-only imports are fine.
 */

const SRC = path.resolve(import.meta.dirname, '..');
const CIRCLE_FILE = path.join(SRC, 'lib', 'account', 'circle');
const SDK_PACKAGE = '@circle-fin/modular-wallets-core';

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

/** Specifiers of static `import … from` / `export … from` statements that are not `import type` / `export type`. */
function staticValueImports(source: string): string[] {
  const found: string[] = [];
  const statement = /^\s*(?:import|export)\s+(?!type\b)([^'";]*?)\s*from\s*['"]([^'"]+)['"]/gm;
  for (const match of source.matchAll(statement)) found.push(match[2]);
  return found;
}

function resolvesTo(spec: string, fromFile: string): string | null {
  if (spec.startsWith('@/')) return path.join(SRC, spec.slice(2));
  if (spec.startsWith('.')) return path.resolve(path.dirname(fromFile), spec);
  return null;
}

describe('Circle SDK stays out of the first page load', () => {
  it('finds value imports and skips type-only ones', () => {
    const source = [
      "import type { CallResult } from '@/lib/account/circle';",
      "import {\n  sendCalls,\n} from './circle';",
      "export { isUserCancel } from '@/lib/user-cancel';",
      "export type { PasskeyCredential } from './credential';",
      "const sdk = () => import('./circle');",
    ].join('\n');
    expect(staticValueImports(source)).toEqual(['./circle', '@/lib/user-cancel']);
  });

  it('no app file statically imports circle.ts or the SDK package', () => {
    const offenders: string[] = [];
    for (const file of walk(SRC)) {
      const rel = path.relative(SRC, file).replace(/\\/g, '/');
      for (const spec of staticValueImports(readFileSync(file, 'utf8'))) {
        const target = resolvesTo(spec, file)?.replace(/\.tsx?$/, '');
        if (target === CIRCLE_FILE) offenders.push(`${rel} imports ${spec}`);
        if (spec === SDK_PACKAGE && rel !== 'lib/account/circle.ts') offenders.push(`${rel} imports ${spec}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
