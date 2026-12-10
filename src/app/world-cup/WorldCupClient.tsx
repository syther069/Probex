import type { ReactNode } from 'react';
import Link from 'next/link';
import PageContainer from '@/components/layout/PageContainer';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import type { Market } from '@/types';

interface Fixture {
  homeTeam: string;
  awayTeam: string;
  league: string;
}

interface LiveMatch {
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  minute: number;
}

interface WorldCupClientProps {
  upcomingFixtures: Fixture[];
  liveMatches: LiveMatch[];
  footballMarkets: Market[];
}

function Teams({ home, away, middle }: { home: string; away: string; middle: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
      <span className="truncate text-right text-sm font-medium text-ink">{home}</span>
      {middle}
      <span className="truncate text-sm font-medium text-ink">{away}</span>
    </div>
  );
}

export default function WorldCupClient({ upcomingFixtures, liveMatches, footballMarkets }: WorldCupClientProps) {
  return (
    <PageContainer className="space-y-10 pt-8 pb-24 md:pb-16">
      <header>
        <h1 className="text-[28px] font-semibold tracking-tight text-ink sm:text-[32px]">Football</h1>
        <p className="mt-1 max-w-reading text-sm text-ink-2">
          International and club football markets. Each one comes with an AI forecast; you trade YES or NO.
        </p>
      </header>

      {liveMatches.length > 0 && (
        <section aria-labelledby="live-heading">
          <h2 id="live-heading" className="mb-3 text-lg font-semibold text-ink">Live now</h2>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {liveMatches.map((m, i) => (
              <div key={`${m.homeTeam}-${m.awayTeam}-${i}`} className="rounded-xl border border-rule bg-panel p-4">
                <Chip tone="danger" className="mb-3">Live {m.minute}&apos;</Chip>
                <Teams home={m.homeTeam} away={m.awayTeam} middle={<span className="font-mono text-xl font-semibold text-ink num">{m.homeScore}–{m.awayScore}</span>} />
              </div>
            ))}
          </div>
        </section>
      )}

      <section aria-labelledby="fixtures-heading">
        <h2 id="fixtures-heading" className="mb-3 text-lg font-semibold text-ink">Upcoming fixtures</h2>
        {upcomingFixtures.length === 0 ? (
          <EmptyState
            title="No fixtures listed right now"
            body="Fixtures appear here when the feed has upcoming matches."
            action={<Button href="/markets?category=football" variant="secondary">Football markets</Button>}
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {upcomingFixtures.map((fixture, i) => (
              <div key={`${fixture.homeTeam}-${fixture.awayTeam}-${i}`} className="rounded-xl border border-rule bg-panel p-4">
                <p className="mb-3 truncate text-xs text-ink-3">{fixture.league}</p>
                <Teams home={fixture.homeTeam} away={fixture.awayTeam} middle={<span className="text-xs text-ink-3">vs</span>} />
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="markets-heading">
        <h2 id="markets-heading" className="mb-3 text-lg font-semibold text-ink">Football markets</h2>
        {footballMarkets.length === 0 ? (
          <EmptyState
            title="No football markets yet"
            body="New markets are added as fixtures are announced."
            action={<Button href="/markets" variant="secondary">All markets</Button>}
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {footballMarkets.map((market) => (
              <article key={market.marketId} className="flex flex-col rounded-xl border border-rule bg-panel p-5">
                <h3 className="text-base font-semibold text-ink">
                  <Link href={`/market/${encodeURIComponent(market.marketId)}`} className="hover:underline">{market.title}</Link>
                </h3>
                {market.summary && <p className="mt-2 text-sm text-ink-2">{market.summary}</p>}
                {(market.bull_case || market.bear_case) && (
                  <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                    {market.bull_case && <div className="rounded-lg bg-sunken p-3"><dt className="text-xs font-medium text-yes">Case for YES</dt><dd className="mt-1 text-ink-2">{market.bull_case}</dd></div>}
                    {market.bear_case && <div className="rounded-lg bg-sunken p-3"><dt className="text-xs font-medium text-no">Case for NO</dt><dd className="mt-1 text-ink-2">{market.bear_case}</dd></div>}
                  </dl>
                )}
                <div className="mt-4">
                  <Button href={`/market/${encodeURIComponent(market.marketId)}`} variant="secondary" size="sm">Open market</Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section aria-labelledby="how-heading" className="border-t border-rule pt-8">
        <h2 id="how-heading" className="mb-3 text-lg font-semibold text-ink">How football markets work</h2>
        <ol className="grid gap-6 md:grid-cols-3">
          {[
            ['The AI forecasts', 'The AI reads fixtures, form and standings and gives a probability for the match question.'],
            ['You take a side', 'Buy YES or NO with USDC, with the forecast or against it.'],
            ['The result settles it', 'After the final whistle the official result settles the market and winning positions are paid.'],
          ].map(([title, body], i) => (
            <li key={title}>
              <span className="font-mono text-lg leading-7 text-ink-3 num">{i + 1}</span>
              <h3 className="mt-1 font-medium text-ink">{title}</h3>
              <p className="mt-1 text-sm text-ink-2">{body}</p>
            </li>
          ))}
        </ol>
        <p className="mt-6 text-xs text-ink-3">Some AI forecasts and Ask Grok answers use xAI&apos;s Grok. AI output can be wrong. Not financial advice.</p>
      </section>
    </PageContainer>
  );
}
