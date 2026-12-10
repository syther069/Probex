import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// A server component that imports a plain value from a 'use client' module gets a client reference, not the value.
// Components (PascalCase) are meant to cross that boundary; constants, functions and hooks are not.

const root = path.resolve(import.meta.dirname, '../..');
const isClient = (src: string) => /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*['"]use client['"]/.test(src);

const diskFile = (f: string) => existsSync(f) && statSync(f).isFile();

function walk(dir: string, out: string[]) {
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name)) out.push(full);
  }
}

function resolveImport(from: string, spec: string, isFile: (f: string) => boolean): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = path.join(root, 'src', spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec);
  else return null;
  for (const candidate of [base, `${base}.tsx`, `${base}.ts`, path.join(base, 'index.tsx'), path.join(base, 'index.ts')]) {
    if (isFile(candidate)) return candidate;
  }
  return null;
}

/** Lists `file: name from spec` for server files that import a non-component value from a client module. */
function clientValueImports(files: string[], read: (f: string) => string, isFile = diskFile): string[] {
  const bad: string[] = [];
  for (const file of files) {
    const src = read(file);
    if (isClient(src)) continue;
    for (const m of src.matchAll(/import\s+(?!type\b)([^;]*?)\s+from\s+['"]([^'"]+)['"]/g)) {
      const named = /\{([\s\S]*)\}/.exec(m[1]);
      if (!named) continue;
      const target = resolveImport(file, m[2], isFile);
      if (!target || !isClient(read(target))) continue;
      for (const raw of named[1].split(',')) {
        const name = raw.trim().replace(/\s+as\s+\w+$/, '');
        if (!name || name.startsWith('type ')) continue;
        if (!/^[A-Z][a-z]/.test(name)) bad.push(`${path.relative(root, file).split(path.sep).join('/')}: ${name} from ${m[2]}`);
      }
    }
  }
  return bad;
}

describe('server components import plain values from plain modules', () => {
  it('no server file imports a constant, function or hook from a client module', () => {
    const files: string[] = [];
    for (const dir of ['src/app', 'src/components']) walk(path.join(root, dir), files);
    expect(clientValueImports(files, f => readFileSync(f, 'utf8'))).toEqual([]);
  });

  it('catches multi-line imports and ignores components and types', () => {
    const virtual: Record<string, string> = {
      [path.join(root, 'src/v/Client.tsx')]: "'use client';\nexport const GRID = 'grid';\nexport function Row() {}",
      [path.join(root, 'src/v/Server.tsx')]: "import {\n  GRID,\n  Row,\n  type Props,\n} from './Client';\nimport type { X } from './Client';",
    };
    const bad = clientValueImports([path.join(root, 'src/v/Server.tsx')], f => virtual[f], f => f in virtual);
    expect(bad).toEqual(['src/v/Server.tsx: GRID from ./Client']);
  });
});
