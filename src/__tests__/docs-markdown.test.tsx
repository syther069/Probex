import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import DocsMarkdown from '@/components/docs/DocsMarkdown';

const html = (content: string) => renderToStaticMarkup(<DocsMarkdown source={content} />);

describe('docs blocks', () => {
  it.each([['LF', '\n'], ['CRLF', '\r\n']])('a table keeps its first row, and a callout its title (%s)', (_, nl) => {
    const table = html(['Before', '', ':::definitions', 'First | one', 'Second | two', ':::', '', 'After'].join(nl));
    for (const text of ['Before', 'First', 'one', 'Second', 'two', 'After']) expect(table).toContain(text);
    const callout = html([':::security Take care', 'Text of it.', ':::'].join(nl));
    expect(callout).toContain('Take care');
    expect(callout).toContain('Text of it.');
    expect(callout).not.toContain(':::');
  });

  it('the mainnet page says what a winning token pays', () => {
    const page = html(readFileSync('content/docs/arc-mainnet.md', 'utf8'));
    expect(page).toContain('Winning token');
    expect(page).toContain('Pays 1 USDC');
  });
});
