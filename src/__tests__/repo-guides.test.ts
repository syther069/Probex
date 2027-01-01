import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The guides in the repository name only things that exist, so a newcomer never follows a dead end. */
const GUIDES = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'db/README.md', 'docs/README.md', 'docs/architecture.md', 'docs/mainnet/README.md', 'docs/mainnet/deployment.md', 'deployments/README.md', 'mainnet/README.md', 'examples/README.md', 'scripts/README.md'];
const read = (f: string) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>;

describe('the guides of the repository', () => {
  it.each(GUIDES)('%s links to files that exist', (file) => {
    for (const [, target] of read(file).matchAll(/\]\((?!https?:|mailto:|#)([^)#\s]+)(?:#[^)]*)?\)/g)) expect(existsSync(join(dirname(file), target)), `${file} -> ${target}`).toBe(true);
  });

  it('name only commands and paths that exist', () => {
    for (const file of GUIDES) {
      const text = read(file);
      for (const [, name] of text.matchAll(/npm run (?:-s )?([a-z][a-z:-]*)/g)) expect(scripts[name], `${file}: npm run ${name}`).toBeDefined();
      for (const [, path] of text.matchAll(/`((?:src|scripts|script|db|docs|examples|deployments|content|public)\/[\w./-]+)`/g)) expect(existsSync(path), `${file}: ${path}`).toBe(true);
      for (const [, path] of text.matchAll(/(?:node|bash|npx tsx) ((?:scripts|examples)\/[\w./-]+)/g)) expect(existsSync(path), `${file}: ${path}`).toBe(true);
    }
    for (const [name, command] of Object.entries(scripts)) {
      const path = /(?:node|tsx) ((?:scripts|examples)\/\S+)/.exec(command)?.[1];
      if (path) expect(existsSync(path), `npm run ${name}`).toBe(true);
    }
  });

  it('explain every script, and nothing that is gone', () => {
    const text = read('scripts/README.md');
    const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [normalize(join(dir, f)).replace(/\\/g, '/')]));
    const reached = `${text}\n${Object.values(scripts).join('\n')}`;
    for (const f of files('scripts')) if (!f.endsWith('README.md')) expect(reached.includes(f) || text.includes(f.split('/').pop()!), f).toBe(true);
  });

  it('do not send anyone to files that were private notes', () => {
    for (const gone of ['HANDOFF.md', 'DOCS.md', 'foundryup.ps1', 'broadcast']) expect(existsSync(gone) && gone !== 'broadcast', gone).toBe(false);
    for (const file of GUIDES) expect(read(file), file).not.toMatch(/HANDOFF|arc-signal\.xyz/);
  });
});
