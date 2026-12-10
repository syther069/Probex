import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// A server component that imports a plain value from a 'use client' module gets a client reference, not the value.
describe('server components import plain values from plain modules', () => {
  it('Footer does not import from the client-only MoreMenu', () => {
    const src = readFileSync('src/components/layout/Footer.tsx', 'utf8');
    expect(src).not.toMatch(/from '\.\/MoreMenu'/);
  });
});
