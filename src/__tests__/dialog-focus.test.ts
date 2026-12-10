import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dialogKeyAction, initialFocusTarget } from '@/components/ui/useDialog';

// Minimal stand-ins for DOM nodes: the helpers only use contains() and identity.
type Node = { id: string };
const close: Node = { id: 'close' };
const input: Node = { id: 'input' };
const submit: Node = { id: 'submit' };
const dialog = { id: 'dialog', contains: (n: unknown) => [close, input, submit].includes(n as Node) };
const outside: Node = { id: 'search-button' };

describe('initialFocusTarget', () => {
  it('keeps focus where autoFocus put it inside the dialog', () => {
    expect(initialFocusTarget(dialog, input, [close, input, submit], null)).toBe(input);
  });
  it('prefers a marked autofocus element over the first button', () => {
    expect(initialFocusTarget(dialog, outside, [close, input, submit], input)).toBe(input);
  });
  it('falls back to the first focusable element, then the dialog', () => {
    expect(initialFocusTarget(dialog, outside, [close, input, submit], null)).toBe(close);
    expect(initialFocusTarget<Node>(dialog, outside, [], null)).toBe(dialog);
  });
});

describe('dialogKeyAction', () => {
  const items = [close, input, submit];
  it('closes on Escape only when there is a close handler', () => {
    expect(dialogKeyAction({ key: 'Escape', shiftKey: false }, input, items, dialog, true)).toBe('close');
    expect(dialogKeyAction({ key: 'Escape', shiftKey: false }, input, items, dialog, false)).toBe(null);
  });
  it('wraps Tab from the last element to the first, and Shift+Tab back', () => {
    expect(dialogKeyAction({ key: 'Tab', shiftKey: false }, submit, items, dialog, true)).toBe(close);
    expect(dialogKeyAction({ key: 'Tab', shiftKey: true }, close, items, dialog, true)).toBe(submit);
    expect(dialogKeyAction({ key: 'Tab', shiftKey: false }, input, items, dialog, true)).toBe(null);
  });
  it('keeps focus on the dialog when it has nothing focusable', () => {
    expect(dialogKeyAction<Node>({ key: 'Tab', shiftKey: false }, dialog, [], dialog, true)).toBe(dialog);
  });
});

describe('every dialog closes on Escape', () => {
  it('each useDialogFocus caller passes a close handler or handles Escape itself', () => {
    const root = path.resolve(import.meta.dirname, '../..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) { if (name !== '__tests__') walk(full); } else if (name.endsWith('.tsx')) files.push(full);
      }
    };
    walk(path.join(root, 'src'));
    const missing = files.filter(file => {
      const src = readFileSync(file, 'utf8');
      const calls = [...src.matchAll(/\b(?:useDialogFocus|useTradingDialog)\(([^)]*)\)/g)];
      return calls.some(call => !call[1].includes(',') && !src.includes("'Escape'"));
    });
    expect(missing.map(f => path.relative(root, f).split(path.sep).join('/'))).toEqual([]);
  });
});

describe('trade sheets can always be closed', () => {
  // Before the redesign the X always closed these; a send that never settles must not trap the user.
  it.each(['src/components/account/AccountTradeModal.tsx', 'src/components/account/AccountSellModal.tsx'])('%s closes while busy', (file) => {
    const src = readFileSync(path.resolve(import.meta.dirname, '../..', file), 'utf8');
    expect(src).toMatch(/<Sheet open onClose=\{onClose\}/);
  });
});
