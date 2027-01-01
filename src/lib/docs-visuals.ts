/** What the animated pictures in the docs say. Server side only: the browser parts get these as props. */
import { V2_1_NEW_EVENT_POLICY, V2_1_TRADING_CUTOFF_SECONDS } from '@/lib/contracts-v2_1';

export type FlowIcon = 'search' | 'draft' | 'check' | 'compare' | 'person' | 'chain' | 'trade' | 'ai' | 'source' | 'clock' | 'final' | 'claim'
  | 'passkey' | 'usdc' | 'evidence' | 'median' | 'record' | 'closed' | 'request';
export type FlowStep = { icon: FlowIcon; title: string; who: string; text: string };
export type Flow = { label: string; steps: FlowStep[] };

export const DOCS_FLOWS: Record<'market' | 'x-intents' | 'forecast' | 'settlement' | 'rule' | 'circle', Flow> = {
  market: {
    label: 'The life of a market',
    steps: [
      { icon: 'search', title: 'Idea', who: 'X or a calendar', text: 'A debate on X, or a date on an official calendar.' },
      { icon: 'draft', title: 'Question', who: 'Code checks it', text: 'One YES or NO question, one rule, one official source, one deadline.' },
      { icon: 'person', title: 'Approval', who: 'A person', text: 'Nothing opens before a person has approved it.' },
      { icon: 'trade', title: 'Trading', who: 'Everyone', text: 'People buy YES or NO with USDC. The price moves with every trade.' },
      { icon: 'source', title: 'Result', who: 'The named source', text: 'The result is read from the source, proposed, and open to dispute.' },
      { icon: 'claim', title: 'Payout', who: 'The contract', text: 'Each winning share pays 1 USDC.' },
    ],
  },
  'x-intents': {
    label: 'From a debate on X to a market',
    steps: [
      { icon: 'search', title: 'Scan', who: 'Grok, started by our team', text: 'Grok searches X for the topics people argue about most.' },
      { icon: 'draft', title: 'Draft', who: 'Grok', text: 'Each topic becomes one question with a rule, a source and a deadline.' },
      { icon: 'check', title: 'Check', who: 'Fixed code rules', text: 'Weak wording, wrong sources, bad dates and unsafe topics are rejected. The AI cannot overrule this.' },
      { icon: 'compare', title: 'Compare', who: 'Code', text: 'Activity is scored, and Kalshi and Polymarket are searched for a similar market.' },
      { icon: 'person', title: 'Review', who: 'A person', text: 'A person edits, approves or rejects the draft.' },
      { icon: 'chain', title: 'Publish', who: 'The market contract', text: 'The market opens on Arc, and its terms can no longer change.' },
    ],
  },
  forecast: {
    label: 'How one forecast is made',
    steps: [
      { icon: 'evidence', title: 'Evidence', who: 'One Grok search', text: 'Dated facts from the web and X, each with its source.' },
      { icon: 'ai', title: 'Three styles', who: 'Base rate, inside view, red team', text: 'Three ways of thinking read the same evidence. None of them sees the market price.' },
      { icon: 'median', title: 'Middle answer', who: 'Code', text: 'The middle of the three numbers is the AI forecast.' },
      { icon: 'record', title: 'Record', who: 'Database', text: 'The number, the reasons, the sources and the time are saved with a hash.' },
    ],
  },
  settlement: {
    label: 'From closed to paid',
    steps: [
      { icon: 'closed', title: 'Trading stops', who: 'The contract', text: 'Trading stops before the answer can be known.' },
      { icon: 'request', title: 'Request', who: 'Anyone', text: 'After the close, anyone can ask the oracle contract for a result.' },
      { icon: 'source', title: 'Proposal', who: 'The proposer (our team)', text: 'YES, NO or no clear answer, read from the source named in the market.' },
      { icon: 'clock', title: 'Dispute window', who: 'Anyone', text: 'Anyone can challenge the proposal by posting a bond. Then the arbiter decides.' },
      { icon: 'final', title: 'Final', who: 'Anyone', text: 'With no dispute, anyone can make the result final.' },
      { icon: 'claim', title: 'Claim', who: 'You', text: 'Winning shares pay 1 USDC each. There is no deadline.' },
    ],
  },
  rule: {
    label: 'From a rule to a result',
    steps: [
      { icon: 'draft', title: 'Written', who: 'Before the market opens', text: 'One question, one exact rule, one official source and one deadline.' },
      { icon: 'chain', title: 'Locked', who: 'The market contract', text: 'A fingerprint of the terms is stored on Arc. Nobody can change them after that.' },
      { icon: 'closed', title: 'Trading stops', who: 'The contract', text: 'Buying and selling end before the deadline.' },
      { icon: 'source', title: 'Read', who: 'A person', text: 'We open the named source and apply the rule word by word.' },
      { icon: 'clock', title: 'Challenge', who: 'Anyone', text: 'The proposed result can be disputed for a fixed time.' },
      { icon: 'final', title: 'Final', who: 'The contract', text: 'YES or NO pays 1 USDC a share. No clear answer pays 0.50 USDC a share.' },
    ],
  },
  circle: {
    label: 'Where each Circle and Arc tool is used',
    steps: [
      { icon: 'passkey', title: 'Sign in', who: 'Circle Modular Wallets', text: 'A passkey creates a smart account that you own.' },
      { icon: 'usdc', title: 'Add USDC', who: 'Circle Faucet', text: 'Free test USDC, sent to your account on Arc.' },
      { icon: 'trade', title: 'Trade', who: 'USDC on Arc', text: 'You pay in USDC, and the network fee is in USDC too.' },
      { icon: 'source', title: 'Settle', who: 'Contracts on Arc', text: 'The result and the time to dispute it are recorded on Arc.' },
      { icon: 'claim', title: 'Claim', who: 'USDC on Arc', text: 'The market contract pays you in USDC. Arc Explorer shows the transaction.' },
    ],
  },
};

/** Seconds, from the constants new markets are made with. */
export const SETTLEMENT_TIMES = {
  price: { cutoff: Number(V2_1_TRADING_CUTOFF_SECONDS.crypto), dispute: 7_200 },
  event: { cutoff: Number(V2_1_TRADING_CUTOFF_SECONDS.event), dispute: Number(V2_1_NEW_EVENT_POLICY.livenessSeconds) },
};

export type RoadmapItem = { title: string; text: string };
export type RoadmapStage = { label: 'Live now' | 'Next' | 'Later'; note: string; items: RoadmapItem[] };

export const roadmapId = (label: string) => label.toLowerCase().replace(' ', '-');

/** Chosen by the owner on 1 January 2027. No dates, except on the Updates page for what has shipped. */
export const ROADMAP: RoadmapStage[] = [
  {
    label: 'Live now', note: 'On Arc mainnet, with real USDC.',
    items: [
      { title: 'YES and NO markets', text: 'Orders matched between people, from 0.10 USDC, with low limits. Not audited by an outside firm.' },
      { title: 'AI forecasts', text: 'A second opinion with its sources, next to the market price.' },
      { title: 'Open settlement', text: 'Results from a named source, with at least 24 hours for anyone to dispute.' },
      { title: 'Automatic payouts', text: 'Winners get their USDC without claiming it.' },
    ],
  },
  {
    label: 'Next', note: 'Planned first, side by side.',
    items: [
      { title: 'A quoting engine', text: 'Keeps YES and NO orders open in the markets, so that there is a price to trade at. Run by our team from a wallet of its own, with a fixed limit for losses.' },
      { title: 'An API for apps and AI agents', text: 'Read markets and place signed orders from your own software. Every order is still signed by your own wallet.' },
    ],
  },
  {
    label: 'Later', note: 'Planned after that.',
    items: [
      { title: 'Price markets that settle by themselves', text: 'The contract reads the result from a price feed on Arc. All other markets keep a person who proposes and time to dispute.' },
      { title: 'Markets with many answers', text: 'For example, which team wins the league, and not only YES or NO.' },
      { title: 'External audit', text: 'An independent review of the contract, before any limit goes above 1,000 USDC.' },
      { title: 'Higher limits', text: 'Raised step by step, and only after the audit.' },
    ],
  },
];
