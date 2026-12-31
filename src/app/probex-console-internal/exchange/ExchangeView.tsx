import { Suspense, type ReactNode } from 'react';
import { MarketNetwork } from '@/components/network/TradeNetwork';
import { readOfficialResult } from '@/lib/admin/official-result';
import { exchangeForConsole } from '@/lib/exchange/server';
import { readMarkets, type ExchangeMarket } from '@/lib/exchange/types';
import { getNetwork, pagesOpen, type NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { ConsoleShell, Notice, Section } from '../ConsoleShell';
import NavLink from '../NavLink';
import Advice from './Advice';
import Controls from './Controls';
import { forecastLines } from './Forecasts';
import Markets from './Markets';
import Settlement, { Summary } from './Settlement';
import { Arrived } from './useConsole';

/**
 * The console of the exchange (mainnet). The page around it has checked the passkey session, and that is all the passkey
 * does here: every action is signed in the owner's own wallet. Only the request to add or hide a market goes through a route of
 * this site ([step]/route.ts), which hands it to the exchange server as it is.
 */
export const onExchange = (network: NetworkId): boolean => getNetwork(network).source === 'exchange';

const TITLE = {
  '': 'Probex console', '/settlement': 'Settlement queue', '/creation': 'Creation', '/markets': 'Markets', '/trades': 'Trades', '/users': 'Users', '/controls': 'Controls', '/report': 'X Intents report',
  '/costs': 'Costs', '/audit': 'Audit log',
} as const;
type View = keyof typeof TITLE;

/** What a view would show on testnet, and where it is on mainnet. */
const NOT_HERE: Partial<Record<View, string>> = {
  '/creation': 'A market of the exchange is added on the Markets page. Nothing is created on Arc for it.',
  '/trades': 'There is no list of single matches here. The totals and each market’s volume are on the Analytics page, and every match is an event of the exchange on Arc.',
  '/users': 'There is no list of wallets here. What a wallet holds is on its own Portfolio page.',
  '/report': 'There are no X Intent markets on this network, so there is nothing to report.',
  '/costs': 'What AI forecasts cost is in one list for both networks, on the testnet side of this console. Trading here costs us nothing but Arc’s network fee.',
  '/audit': 'Our server decides nothing on this network, so there is no list here. Making an AI forecast is its only action, and each one is kept with your passkey’s confirmation in the database of mainnet. Every proposal, pause and change of a limit is a transaction on Arc that names the wallet that signed it.',
};

async function Source({ market }: { market: ExchangeMarket }) {
  const reading = await readOrNull('official source', () => readOfficialResult({ kind: 'event', question: market.question, rule: market.rule, sourceUrl: market.sourceUrl }));
  return <Advice id={market.id} reading={reading} readAt={new Date().toISOString()} />;
}

/** What the exchange server says. It comes after the page, which already works without it. */
async function FromServer({ base, view }: { base: string; view: View }) {
  const { markets, health } = await exchangeForConsole();
  if (view === '/markets') return <Arrived sent={markets} health={health} advice={markets ? await forecastLines(base, readMarkets(markets)) : {}} />;
  const ended = markets && view === '/settlement' ? readMarkets(markets).filter((m) => m.status !== 'new' && m.status !== 'final' && m.now >= m.closeTime) : [];
  const advice = Object.fromEntries(ended.map((m) => [m.id, <Suspense key={m.id} fallback={<p role="status" className="text-xs text-ink-2">Reading the source</p>}><Source market={m} /></Suspense>]));
  return <Arrived sent={markets} health={health} advice={advice} />;
}

function Body({ base, view }: { base: string; view: View }): ReactNode {
  const elsewhere = NOT_HERE[view];
  if (elsewhere) return <Section title="Not here"><p className="text-sm text-ink-2">{elsewhere}</p>
    {view === '/creation' ? <NavLink className="text-sm underline" href={`${base}/markets?net=mainnet`}>Open Markets</NavLink> : null}</Section>;
  const later = <Suspense fallback={null}><FromServer base={base} view={view} /></Suspense>;
  return <MarketNetwork id="mainnet">
    {view === '/settlement' ? <Settlement>{later}</Settlement> : view === '/controls' ? <Controls>{later}</Controls>
      : view === '/markets' ? <Markets base={base}>{later}</Markets> : <Summary base={base}>{later}</Summary>}
  </MarketNetwork>;
}

/** One view of the mainnet console. While the exchange is closed it says so, asks nobody and has no button. */
export default function ExchangeView({ base, network, view, children }: { base: string; network: NetworkId; view: View; children?: ReactNode }) {
  const config = getNetwork(network);
  return <ConsoleShell base={base} network={network} view={view}>
    <h1 className={view === '' ? 'text-3xl font-semibold' : 'text-2xl font-semibold'}>{TITLE[view]}</h1>
    {pagesOpen(config) && config.exchange ? <Body base={base} view={view} />
      : <Notice>The exchange on {config.name} is not open yet, so there is nothing to show or to sign here.</Notice>}
    {children}
  </ConsoleShell>;
}
