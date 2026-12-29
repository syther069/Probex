import AiValue from '@/components/ui/AiValue';
import Chip from '@/components/ui/Chip';
import { cx } from '@/components/ui/cx';
import { formatPct } from '@/components/ui/format';
import { Check, Cross } from './icons';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import { recordNote, SMALL_SAMPLE, type Analytics, type MarketResult, type Score } from '@/lib/analytics';
import { InfoTip, MarketLink, PANEL, plural, RowHead } from './parts';
import { TIPS, type Tips } from './tips';

type Side = 'x' | 'market' | 'ai';

const SIDES: { side: Side; what: string; head: string; none: string }[] = [
  { side: 'x', what: 'What posts on X expected', head: 'X', none: 'No reading' },
  { side: 'market', what: 'The price after the last trade', head: 'Market', none: 'No trades' },
  { side: 'ai', what: 'The middle of the AI forecasts', head: 'AI', none: 'No forecast' },
];
const PIPS = 20;
const ROWS = 25;
/** Tighter cells on a phone, so the three readings fit beside the question without scrolling. */
const NARROW = 'max-sm:px-2';

/** One mark per finished market, oldest first: right, wrong, or no reading. The table below says the same in words. */
function Pips({ results, side }: { results: MarketResult[]; side: Side }) {
  return (
    <div aria-hidden className="mt-4 flex flex-wrap gap-1.5">
      {results.slice(0, PIPS).reverse().map((r) => {
        const right = r[side]?.right;
        return (
          <span key={r.marketId} className={cx('inline-flex h-6 w-6 items-center justify-center rounded-full',
            right === undefined ? 'border border-dashed border-rule-strong' : right ? 'bg-success/15 text-success' : 'bg-danger/15 text-danger')}>
            {right === undefined ? null : right ? <Check size={14} /> : <Cross size={14} />}
          </span>
        );
      })}
    </div>
  );
}

function ScoreCard({ what, score, side, results, words }: { what: string; score: Score | null; side: Side; results: MarketResult[]; words: Tips }) {
  return (
    <div className={cx(PANEL, 'p-5 sm:p-6')}>
      <div className="flex items-center gap-1.5">
        <h3 className={cx('text-[15px] font-semibold', side === 'ai' ? 'text-ai' : 'text-ink')}>{words[side].label}</h3>
        <InfoTip tip={words[side]} />
      </div>
      <p className="mt-0.5 text-[13px] text-ink-3">{what}</p>
      {score && score.total > 0 ? (
        <>
          <p className="mt-4 text-[34px] font-semibold leading-none tracking-[-0.03em] text-ink">
            {score.right} of {score.total}
            <span className="ml-2 text-[15px] font-medium tracking-normal text-ink-2">{score.total >= SMALL_SAMPLE ? `${formatPct(score.right / score.total)} right` : 'right'}</span>
          </p>
          <Pips results={results} side={side} />
        </>
      ) : <p className="mt-4 text-[17px] font-medium text-ink-2">{score ? 'No readings yet' : 'Unknown just now'}</p>}
    </div>
  );
}

function ReadingCell({ result, side, none }: { result: MarketResult; side: Side; none: string }) {
  const reading = result[side];
  if (!reading) return <Td className={cx(NARROW, 'text-[13px] text-ink-3')}>{none}</Td>;
  return (
    <Td className={NARROW}>
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {side === 'ai' ? <AiValue value={reading.yes} size="sm" /> : <span className="num font-mono text-sm font-medium text-ink">{formatPct(reading.yes)}</span>}{' '}
        <span className={cx('inline-flex items-center gap-1 text-xs font-medium', reading.right ? 'text-success' : 'text-danger')}>
          {reading.right ? <Check aria-hidden size={14} /> : <Cross aria-hidden size={14} />}
          <span className="sr-only sm:not-sr-only">{reading.right ? 'right' : 'wrong'}</span>
        </span>
      </span>
      {side === 'market' && result.market && <span className="block whitespace-nowrap text-xs text-ink-3">{plural(result.market.trades, 'trade')}</span>}
      {side === 'ai' && result.ai && <span className="block whitespace-nowrap text-xs text-ink-3">{result.ai.agents} agents</span>}
    </Td>
  );
}

/** `only`: the one side this network has a reading of. */
export default function WhoWasRight({ record, results, only, words = TIPS }: { record: Analytics['record']; results: MarketResult[]; only?: Side; words?: Tips }) {
  const sides = only ? SIDES.filter((s) => s.side === only) : SIDES;
  const ended = results.filter((r) => r.result !== 'CANCELLED');
  if (ended.length === 0) return <p className="text-[15px] text-ink-2">{recordNote(0)}</p>;
  return (
    <>
      <div className={cx('grid gap-3 sm:gap-4', only ? '' : 'sm:grid-cols-3')}>
        {sides.map(({ side, what }) => <ScoreCard key={side} what={what} side={side} score={record[side]} results={ended} words={words} />)}
      </div>
      <p className="mt-4 max-w-reading text-sm leading-relaxed text-ink-2">
        <strong className="font-semibold text-ink">{recordNote(record.results, only !== undefined)}</strong>
        {!only && record.allThree < record.results && ` All three had a reading on ${record.allThree ? `only ${record.allThree}` : 'none'} of these markets, so the counts are not a ranking.`}
      </p>
      <div className={cx(PANEL, 'mt-5 overflow-hidden')}>
        <Table>
          <caption className="sr-only">Chance of YES that {only ? 'the market' : 'X, the market and the AI'} gave before trading stopped, and whether it was on the side that won</caption>
          <thead className="border-b border-rule">
            <tr>
              <Th className={NARROW}>Question</Th>
              <Th className="hidden sm:table-cell">Result</Th>
              {sides.map(({ side, head }) => <Th key={side} className={NARROW}>{head}<span className="sr-only">: chance of YES</span></Th>)}
            </tr>
          </thead>
          <tbody>
            {ended.slice(0, ROWS).map((r) => (
              <Tr key={r.marketId}>
                <RowHead className={cx(NARROW, 'min-w-[112px] max-w-[520px]')}>
                  <MarketLink id={r.marketId}>{r.question}</MarketLink>
                  <span className="mt-1 block text-xs text-ink-2 sm:hidden">Result: {r.result}</span>
                </RowHead>
                <Td className="hidden sm:table-cell"><Chip tone={r.result === 'YES' ? 'yes' : 'no'}>{r.result}</Chip></Td>
                {sides.map(({ side, none }) => <ReadingCell key={side} result={r} side={side} none={!record[side] ? 'Unknown' : none} />)}
              </Tr>
            ))}
          </tbody>
        </Table>
      </div>
      <p className="mt-2 text-xs text-ink-3">
        Percentages are the chance of YES. 50% or more counts as YES.{ended.length > ROWS && ` The newest ${ROWS} are listed; the counts cover all ${ended.length}.`}
      </p>
    </>
  );
}
