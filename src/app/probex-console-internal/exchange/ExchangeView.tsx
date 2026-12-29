import { Suspense, type ReactNode } from 'react';
import { MarketNetwork } from '@/components/network/TradeNetwork';
import { readOfficialResult } from '@/lib/admin/official-result';
import { exchangeForConsole } from '@/lib/exchange/server';
import { readMarkets, type ExchangeMarket } from '@/lib/exchange/types';
import { getNetwork, pagesOpen, type NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { ConsoleShell, Loading, Notice, Section } from '../ConsoleShell';
import NavLink from '../NavLink';
import Advice from './Advice';
import Controls from './Controls';
import Settlement, { Summary } from './Settlement';

/**
 * The console of the exchange (mainnet). The page around it has checked the passkey session, and that is all the passkey
 * does here: every action is a transaction the owner signs in their own wallet. There is no server route behind it.
 */
export const onExchange = (network: NetworkId): boolean => getNetwork(network).source === 'exchange';

const TITLE = {
  '': 'Probex console', '/settlement': 'Settlement queue', '/creation': 'Creation', '/markets': 'Markets', '/trades': 'Trades', '/users': 'Users', '/controls': 'Controls', '/report': 'X Intents report',
  '/costs': 'Costs', '/audit': 'Audit log',
} as const;
type View = keyof typeof TITLE;

/** What a view would show on testnet, and where it is on mainnet. */
const NOT_HERE: Partial<Record<View, string>> = {
  '/creation': 'Markets cannot be added or changed from the console yet. The exchange server starts with the markets of its own file. This comes with the database of the exchange.',
  '/markets': 'All markets of the exchange, with their state and next step, are on the Settlement page.',
  '/trades': 'There is no list of single matches here. The totals and each market’s volume are on the Analytics page, and every match is an event of the exchange on Arc.',
  '/users': 'There is no list of wallets here. What a wallet holds is on its own Portfolio page.',
  '/report': 'There are no X Intent markets on this network, so there is nothing to report.',
  '/costs': 'The costs of services such as AI forecasts are on the testnet side of this console. The exchange uses none of them.',
  '/audit': 'Nothing on this network is decided by our server, so there is no log of ours. Every proposal, pause and change of a limit is a transaction on Arc that names the wallet that signed it.',
};

async function Source({ market }: { market: ExchangeMarket }) {
  const reading = await readOrNull('official source', () => readOfficialResult({ kind: 'event', question: market.question, rule: market.rule, sourceUrl: market.sourceUrl }));
  return <Advice id={market.id} reading={reading} readAt={new Date().toISOString()} />;
}

async function SettlementData() {
  const { markets } = await exchangeForConsole();
  const ended = markets ? readMarkets(markets).filter((m) => m.status !== 'new' && m.status !== 'final' && m.now >= m.closeTime) : [];
  const advice = Object.fromEntries(ended.map((m) => [m.id, <Suspense key={m.id} fallback={<p role="status" className="text-xs text-ink-2">Reading the source</p>}><Source market={m} /></Suspense>]));
  return <Settlement sent={markets} advice={advice} />;
}
async function ControlsData() {
  const { markets, health } = await exchangeForConsole();
  return <Controls sent={markets} health={health} />;
}
async function HomeData({ base }: { base: string }) {
  const { markets } = await exchangeForConsole();
  return <Summary base={base} sent={markets} />;
}

function Body({ base, view }: { base: string; view: View }): ReactNode {
  const elsewhere = NOT_HERE[view];
  if (elsewhere) return <Section title="Not here"><p className="text-sm text-ink-2">{elsewhere}</p>
    {view === '/markets' ? <NavLink className="text-sm underline" href={`${base}/settlement?net=mainnet`}>Open Settlement</NavLink> : null}</Section>;
  return <MarketNetwork id="mainnet"><Suspense fallback={<Loading what="Asking the exchange server" />}>
    {view === '/settlement' ? <SettlementData /> : view === '/controls' ? <ControlsData /> : <HomeData base={base} />}
  </Suspense></MarketNetwork>;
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
