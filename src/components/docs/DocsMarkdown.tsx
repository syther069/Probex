import React, { Children, Fragment, isValidElement, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import Markdown, { type Components } from 'react-markdown';
import { ArrowUpRight, ExternalLink } from 'lucide-react';
import { slugifyHeading } from '@/lib/docs-content';
import { DOCS_FLOWS, SETTLEMENT_TIMES } from '@/lib/docs-visuals';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import CodeBlock from './CodeBlock';
import ContractAddress from './ContractAddress';
import DefinitionTable, { type DefinitionItem } from './DefinitionTable';
import DocsCallout, { type DocsCalloutVariant } from './DocsCallout';
import DocsFlow from './DocsFlow';
import DocsPayout from './DocsPayout';
import { DocsArchitecture, DocsRoadmap, DocsThreeNumbers } from './DocsPictures';
import DocsTimeline from './DocsTimeline';

/**
 * A docs page is Markdown plus blocks between ":::name title" and ":::":
 *   definitions  "term | meaning" on each line
 *   table        cells between "|"; the first line is the head. {Live} at the start of a cell is a status label
 *   steps        "title | text" on each line, numbered
 *   cards        "/docs/page | title | text" on each line
 *   address      a contract address, with its name as the title
 *   code         an exact quote of the file named in the title (docs-site.test.tsx compares them)
 *   visual       an animated picture, by name
 * Every other name is a callout.
 */
const CALLOUTS = ['testnet', 'important', 'security', 'implemented', 'planned', 'technical'] as const;
const BLOCK = new RegExp(`^:::(${[...CALLOUTS, 'definitions', 'table', 'steps', 'cards', 'address', 'code', 'visual'].join('|')})(?:[ \\t]+([^\\n]+))?\\n([\\s\\S]*?)^:::[ \\t]*$`, 'gm');
const REPO = 'https://github.com/syther069/Probex/blob/main/';

const STATUS_TONES: Record<string, ChipTone> = {
  Contract: 'success', Website: 'info', Person: 'ai', You: 'neutral',
  Live: 'success', 'In use': 'success', 'Built, off': 'warning', 'In progress': 'ai', Planned: 'info', Proposed: 'neutral', Exploring: 'neutral',
};

const VISUALS: Record<string, () => ReactNode> = {
  'flow-market': () => <DocsFlow {...DOCS_FLOWS.market} />,
  'flow-x-intents': () => <DocsFlow {...DOCS_FLOWS['x-intents']} />,
  'flow-forecast': () => <DocsFlow {...DOCS_FLOWS.forecast} />,
  'flow-settlement': () => <DocsFlow {...DOCS_FLOWS.settlement} />,
  'flow-rule': () => <DocsFlow {...DOCS_FLOWS.rule} />,
  'flow-circle': () => <DocsFlow {...DOCS_FLOWS.circle} />,
  timeline: () => <DocsTimeline {...SETTLEMENT_TIMES} />,
  payout: () => <DocsPayout />,
  roadmap: () => <DocsRoadmap />,
  architecture: () => <DocsArchitecture />,
  'three-numbers': () => <DocsThreeNumbers />,
};

const linesOf = (content: string) => content.split('\n').map((line) => line.trim()).filter(Boolean);
/** Quotes keep the indentation of their file; the part all lines share is dropped. */
const dedent = (code: string) => {
  const lines = code.replace(/\n$/, '').split('\n');
  const shared = Math.min(...lines.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length));
  return lines.map((l) => l.slice(shared)).join('\n');
};
const cellsOf = (line: string) => line.split('|').map((cell) => cell.trim());

function textFromChildren(children: ReactNode): string {
  return Children.toArray(children)
    .map((child) => (typeof child === 'string' ? child : isValidElement<{ children?: ReactNode }>(child) ? textFromChildren(child.props.children) : ''))
    .join('');
}

const linkClass = 'font-medium text-ink underline decoration-ink/30 underline-offset-4 transition-colors hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink';

const inline: Components = {
  strong: ({ children }) => <strong className="font-semibold text-ink">{children}</strong>,
  a: ({ href = '', children }) => (href.startsWith('http')
    ? <a href={href} target="_blank" rel="noreferrer" className={linkClass}>{children}<ExternalLink className="ml-1 inline h-3 w-3 align-baseline" aria-hidden="true" /></a>
    : <Link href={href} className={linkClass}>{children}</Link>),
  code: ({ className, children }) => (
    <code className={className ?? 'break-words rounded border border-rule bg-sunken px-1.5 py-0.5 font-mono text-[0.86em] text-ink'}>{children}</code>
  ),
};

/** One line of Markdown inside a cell, a card or a step: no paragraph around it. */
const Inline = ({ text }: { text: string }) => <Markdown components={{ ...inline, p: ({ children }) => <Fragment>{children}</Fragment> }}>{text}</Markdown>;

function Cell({ text }: { text: string }) {
  const status = /^\{([^}]+)\}\s*(.*)$/.exec(text);
  if (!status) return <Inline text={text} />;
  return <><Chip tone={STATUS_TONES[status[1]] ?? 'neutral'}>{status[1]}</Chip>{status[2] && <span className="mt-1 block text-ink-2"><Inline text={status[2]} /></span>}</>;
}

function Table({ content }: { content: string }) {
  const [head, ...rows] = linesOf(content).map(cellsOf);
  return (
    <div className="custom-scrollbar my-7 overflow-x-auto rounded-xl border border-rule bg-panel" tabIndex={0} role="region" aria-label={head.join(', ')}>
      <table className="w-full min-w-[520px] text-left text-sm">
        <thead className="border-b border-rule bg-sunken"><tr>{head.map((h) => <th key={h} scope="col" className="px-4 py-3 text-xs font-semibold text-ink-2">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.join('|')} className="border-b border-rule transition-colors last:border-0 hover:bg-sunken/60">
              {row.map((cell, i) => <td key={i} className={`px-4 py-3 align-top leading-relaxed ${i === 0 ? 'font-medium text-ink' : 'text-ink-2'}`}><Cell text={cell} /></td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Steps({ content }: { content: string }) {
  return (
    <ol className="my-7">
      {linesOf(content).map(cellsOf).map(([title, ...text], i, all) => (
        <li key={title} className="anim-rise relative flex gap-4 pb-7 last:pb-0" style={{ animationDelay: `${i * 70}ms` }}>
          {i < all.length - 1 && <span aria-hidden className="absolute bottom-0 left-[17px] top-10 w-px bg-rule" />}
          <span aria-hidden className="num grid h-9 w-9 shrink-0 place-items-center rounded-full border border-rule bg-panel font-mono text-[13px] font-semibold text-ink">{i + 1}</span>
          <div className="min-w-0 pt-1.5">
            <p className="text-[15px] font-semibold text-ink">{title}</p>
            <p className="mt-1 text-[15px] leading-relaxed text-ink-2"><Inline text={text.join('|')} /></p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Cards({ content }: { content: string }) {
  return (
    <ul className="my-7 grid gap-3 sm:grid-cols-2">
      {linesOf(content).map(cellsOf).map(([href, title, text], i) => (
        <li key={href} className="anim-rise" style={{ animationDelay: `${i * 60}ms` }}>
          <Link href={href} className="group block h-full rounded-xl border border-rule bg-panel p-5 transition-[border-color,box-shadow,transform] duration-200 ease-out-expo hover:-translate-y-0.5 hover:border-rule-strong hover:shadow-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink motion-reduce:transform-none">
            <span className="flex items-center justify-between gap-3 text-base font-semibold tracking-[-0.01em] text-ink">
              {title}<ArrowUpRight aria-hidden className="h-4 w-4 shrink-0 text-ink-3 transition-transform duration-200 group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-ink" />
            </span>
            <span className="mt-1.5 block text-sm leading-relaxed text-ink-2">{text}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function MarkdownBlock({ content }: { content: string }) {
  return (
    <Markdown
      components={{
        ...inline,
        h2: ({ children }) => {
          const id = slugifyHeading(textFromChildren(children));
          return (
            <h2 id={id} className="group mb-3 mt-12 scroll-mt-32 lg:scroll-mt-24 text-[22px] font-semibold tracking-[-0.025em] text-ink sm:text-2xl">
              <a href={`#${id}`} className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
                {children}<span className="ml-2 font-mono text-lg text-ink/0 transition-colors group-hover:text-ink-3" aria-hidden="true">#</span>
              </a>
            </h2>
          );
        },
        h3: ({ children }) => <h3 id={slugifyHeading(textFromChildren(children))} className="mb-2 mt-8 scroll-mt-32 lg:scroll-mt-24 text-lg font-semibold tracking-[-0.015em] text-ink">{children}</h3>,
        p: ({ children }) => <p className="my-4 text-[15px] leading-[1.7] text-ink-2 sm:text-base sm:leading-[1.7]">{children}</p>,
        ul: ({ children }) => <ul className="my-4 list-disc space-y-2 pl-5 text-[15px] leading-relaxed text-ink-2 marker:text-ink-3 sm:text-base">{children}</ul>,
        ol: ({ children }) => <ol className="my-4 list-decimal space-y-2.5 pl-5 text-[15px] leading-relaxed text-ink-2 marker:font-mono marker:text-ink-3 sm:text-base">{children}</ol>,
        li: ({ children }) => <li className="pl-1">{children}</li>,
        hr: () => <hr className="my-10 border-rule" />,
        pre: ({ children }) => {
          const child = Children.only(children);
          if (!isValidElement(child)) return <pre>{children}</pre>;
          const { props } = child as ReactElement<{ className?: string; children?: ReactNode }>;
          return <CodeBlock code={String(props.children ?? '').replace(/\n$/, '')} language={props.className?.replace('language-', '')} />;
        },
        blockquote: ({ children }) => <blockquote className="my-6 rounded-r-lg border-l-2 border-mark bg-sunken py-1.5 pl-5 pr-4">{children}</blockquote>,
      }}
    >
      {content}
    </Markdown>
  );
}

function Block({ kind, title, content }: { kind: string; title?: string; content: string }) {
  switch (kind) {
    case 'definitions': {
      const items: DefinitionItem[] = linesOf(content).map(cellsOf).map(([term, ...rest]) => ({ term, definition: <Inline text={rest.join('|')} /> }));
      return <DefinitionTable items={items} />;
    }
    case 'table': return <Table content={content} />;
    case 'steps': return <Steps content={content} />;
    case 'cards': return <Cards content={content} />;
    case 'address': return <ContractAddress label={title ?? 'Contract'} address={content.trim()} />;
    case 'code': return <CodeBlock code={dedent(content)} language={title?.split('/').at(-1)} href={title ? REPO + title : undefined} />;
    case 'visual': return VISUALS[(title ?? '').trim()]?.() ?? null;
    default: return <DocsCallout variant={kind as DocsCalloutVariant} title={title}><MarkdownBlock content={content} /></DocsCallout>;
  }
}

export default function DocsMarkdown({ source }: { source: string }) {
  const text = source.replace(/\r\n/g, '\n');
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(BLOCK)) {
    if (match.index > cursor) parts.push(<MarkdownBlock key={cursor} content={text.slice(cursor, match.index)} />);
    parts.push(<Block key={`b${match.index}`} kind={match[1]} title={match[2]?.trim()} content={match[3]} />);
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(<MarkdownBlock key={cursor} content={text.slice(cursor)} />);
  return <div className="docs-article [&>:first-child]:mt-0">{parts}</div>;
}
