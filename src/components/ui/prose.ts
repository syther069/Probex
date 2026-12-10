/** Typography plugin classes themed with Probex roles, so long-form text follows light and dark. */
export const PROSE = [
  'prose max-w-none text-[15px] leading-relaxed',
  'prose-headings:font-semibold prose-headings:tracking-tight prose-headings:text-ink',
  'prose-p:text-ink-2 prose-li:text-ink-2 prose-li:marker:text-ink-3 prose-strong:text-ink',
  'prose-a:text-ink prose-a:underline-offset-4 hover:prose-a:text-ink-2',
  'prose-code:font-mono prose-code:text-ink prose-code:before:content-none prose-code:after:content-none',
  'prose-pre:bg-sunken prose-pre:text-ink prose-hr:border-rule',
  'prose-blockquote:border-rule-strong prose-blockquote:text-ink-2',
  'prose-th:text-ink prose-td:text-ink-2 prose-thead:border-rule prose-tr:border-rule',
].join(' ');
