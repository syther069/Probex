import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import Dialog from '@/components/ui/Dialog';
import Sheet from '@/components/ui/Sheet';
import Select, { selectReducer, type SelectState } from '@/components/ui/Select';
import Menu from '@/components/ui/Menu';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('selectReducer', () => {
  const open: SelectState = { open: true, active: 1 };

  it('moves the active option with arrow keys and clamps at the ends', () => {
    expect(selectReducer(open, 'ArrowDown', 3)).toEqual({ state: { open: true, active: 2 } });
    expect(selectReducer({ open: true, active: 2 }, 'ArrowDown', 3)).toEqual({ state: { open: true, active: 2 } });
    expect(selectReducer({ open: true, active: 0 }, 'ArrowUp', 3)).toEqual({ state: { open: true, active: 0 } });
  });

  it('commits on Enter and closes', () => {
    expect(selectReducer(open, 'Enter', 3)).toEqual({ state: { open: false, active: 1 }, commit: 1 });
  });

  it('closes on Escape without committing', () => {
    expect(selectReducer(open, 'Escape', 3)).toEqual({ state: { open: false, active: 1 } });
  });

  it('opens on ArrowDown or Enter when closed', () => {
    expect(selectReducer({ open: false, active: 0 }, 'ArrowDown', 3).state.open).toBe(true);
    expect(selectReducer({ open: false, active: 0 }, 'Enter', 3).state.open).toBe(true);
  });
});

describe('Dialog and Sheet', () => {
  it('renders an accessible modal dialog labelled by its title', () => {
    const out = html(<Dialog open onClose={vi.fn()} title="Sign in to Probex">Body</Dialog>);
    expect(out).toContain('role="dialog"');
    expect(out).toContain('aria-modal="true"');
    const labelled = out.match(/aria-labelledby="([^"]+)"/)?.[1];
    expect(labelled).toBeTruthy();
    expect(out).toContain(`id="${labelled}"`);
    expect(out).toContain('aria-label="Close"');
  });

  it('renders nothing when closed', () => {
    expect(html(<Dialog open={false} onClose={vi.fn()} title="x">Body</Dialog>)).toBe('');
    expect(html(<Sheet open={false} onClose={vi.fn()} title="x">Body</Sheet>)).toBe('');
  });

  it('sheet is a bottom sheet on small screens', () => {
    const out = html(<Sheet open onClose={vi.fn()} title="Trade">Body</Sheet>);
    expect(out).toContain('role="dialog"');
    expect(out).toMatch(/bottom-0/);
  });
});

describe('Select and Menu', () => {
  it('select is a button that controls a listbox', () => {
    const out = html(<Select label="Sort" value="new" options={[{ value: 'new', label: 'New' }, { value: 'vol', label: 'Volume' }]} onChange={vi.fn()} />);
    expect(out).toContain('aria-haspopup="listbox"');
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain('New');
  });

  it('menu trigger announces a menu', () => {
    const out = html(<Menu label="More" trigger="More" items={[{ label: 'Docs', href: '/docs' }]} />);
    expect(out).toContain('aria-haspopup="menu"');
  });
});
