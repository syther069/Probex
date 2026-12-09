import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const EXTENSIONS = new Set(['.ts', '.tsx', '.css', '.json', '.md']);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return EXTENSIONS.has(path.extname(name)) ? [full] : [];
  });
}

describe('source encoding', () => {
  // Next's compiler refuses files that are not valid UTF-8, which breaks the whole page at runtime.
  it('every source file is valid UTF-8', () => {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const bad = sourceFiles(ROOT).filter((file) => {
      try { decoder.decode(readFileSync(file)); return false; } catch { return true; }
    });
    expect(bad.map((f) => path.relative(ROOT, f))).toEqual([]);
  });
});
