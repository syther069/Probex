/** The pages of /docs, in reading order. Each one is a file in content/docs. Pure, so the sidebar can use it in the browser. */
export type DocsStatus = 'live' | 'planned' | 'risk' | 'reference';

export type DocsArticle = {
  /** Also the file name in content/docs ('' is index.md). */
  slug: string;
  title: string;
  description: string;
  section: string;
  status: DocsStatus;
  keywords: string[];
};

export const docsSections = [
  { id: 'start', label: 'Start here' },
  { id: 'use', label: 'Use Probex' },
  { id: 'markets', label: 'Markets' },
  { id: 'x-intents', label: 'X Intents' },
  { id: 'ai', label: 'AI forecast' },
  { id: 'settlement', label: 'Settlement' },
  { id: 'rules', label: 'Rules and regulations' },
  { id: 'developers', label: 'Developers' },
  { id: 'trust', label: 'Trust' },
  { id: 'project', label: 'Project' },
] as const;
export type DocsSectionId = (typeof docsSections)[number]['id'];

const page = (section: DocsSectionId, slug: string, title: string, description: string, keywords: string, status: DocsStatus = 'live'): DocsArticle =>
  ({ section, slug, title, description, status, keywords: keywords.split(', ') });

export const docsArticles: DocsArticle[] = [
  page('start', '', 'Probex documentation', 'Everything about Probex: how to trade, how markets, forecasts and results work, and what comes next.', 'overview, prediction market, arc testnet'),
  page('start', 'probex-101', 'Probex 101', 'The whole idea in two minutes, with one example.', 'what is probex, basics, beginner, explain'),
  page('start', 'how-it-works', 'How it works', 'From a debate or an official date to a payout, step by step.', 'flow, overview, process'),
  page('start', 'first-trade', 'Your first trade', 'Sign in, get free test USDC, buy, sell and claim.', 'guide, getting started, tutorial, buy, faucet'),

  page('use', 'accounts', 'Accounts and sign-in', 'Use a passkey or your own wallet. Probex never holds your keys or funds.', 'passkey, wallet, sign in, login, smart account, metamask'),
  page('use', 'usdc', 'Get and withdraw USDC', 'Free test USDC, real USDC on mainnet, and how to take USDC out.', 'faucet, deposit, withdraw, gas'),
  page('use', 'buy-and-sell', 'Buy and sell', 'What each number in the trade panel means.', 'trade, slippage, price impact, sell, minimum'),
  page('use', 'portfolio', 'Portfolio and claims', 'See your positions, your history, and claim what you won.', 'claim, positions, history, winnings, payout'),
  page('use', 'profile', 'Your profile', 'What a profile can hold, and what other people can see.', 'privacy, public, bio, username, discord, email', 'planned'),

  page('markets', 'market-types', 'Market types', 'Price markets, event markets and Word Watch.', 'price market, event market, word watch, probex pick'),
  page('markets', 'prices-and-payouts', 'Prices, shares and payouts', 'Why a price is a chance, and how to work out what you can win.', 'odds, probability, calculator, share, formula, amm, pool'),
  page('markets', 'fees-and-limits', 'Fees and limits', 'What a trade costs, and the smallest and largest amounts.', 'fee, cost, limit, minimum, maximum, gas'),
  page('markets', 'market-lifecycle', 'Market lifecycle', 'Every state a market can be in, from open to paid.', 'open, closed, resolved, voided, state'),

  page('x-intents', 'x-intents', 'What X Intents are', 'Debates on X, turned into questions people can trade.', 'x, twitter, debate, intent, lean'),
  page('x-intents', 'how-x-intents-work', 'How X Intents work', 'Scan, draft, check, compare, review, publish.', 'grok, scan, draft, review, x lean, sample'),
  page('x-intents', 'how-we-choose-markets', 'How we choose markets', 'The rules a question must pass before it can open.', 'rules, selection, insider, manipulation, source, criteria'),
  page('x-intents', 'x-intents-next', 'What comes next for X Intents', 'How we plan to improve it, and why.', 'v3, plan, future, improve', 'planned'),

  page('ai', 'ai-forecast', 'What the AI forecast is', 'A second opinion next to the market price.', 'ai, forecast, grok, probability'),
  page('ai', 'how-ai-forecasts-work', 'How the AI forecast works', 'One evidence search, three ways of thinking, one middle answer.', 'base rate, inside view, red team, evidence, median'),
  page('ai', 'track-record', 'Track record', 'How we compare X, the market and the AI with the real result.', 'score, brier, accuracy, who was right, analytics'),
  page('ai', 'ai-forecast-next', 'What comes next for the AI forecast', 'How we plan to improve it, and why.', 'plan, future, improve, automatic', 'planned'),

  page('settlement', 'settlement', 'How settlement works', 'Who decides a result, and when it becomes final.', 'result, resolution, outcome, oracle, dispute window'),
  page('settlement', 'price-markets', 'Price markets', 'How a crypto price becomes YES or NO.', 'coingecko, bitcoin, price, closing price'),
  page('settlement', 'event-markets', 'Event markets and sources', 'How an official page becomes YES or NO, and which sources count.', 'source, official, federal reserve, league, allowlist'),
  page('settlement', 'disputes-and-voids', 'Disputes and voided markets', 'How to challenge a result, and what happens when there is no clear answer.', 'dispute, bond, arbiter, void, refund, cancelled'),
  page('settlement', 'settlement-in-code', 'Settlement in code', 'The real contract code behind each step.', 'solidity, contract, proposeOutcome, settle, arbitrate'),
  page('settlement', 'settlement-example', 'A real settlement, step by step', 'One finished Bitcoin market, with its transactions on Arc.', 'example, proof, transaction, bitcoin'),

  page('rules', 'rules', 'Rules at a glance', 'Ten short rules, and who or what enforces each one.', 'rules, regulations, policy, conditions, enforce', 'reference'),
  page('rules', 'market-rules', 'Market rules', 'How to read the rule of a market, and what happens in unusual cases.', 'postponed, late, unclear, source, utc, word watch, mistake, revision', 'reference'),
  page('rules', 'trading-rules', 'Trading rules', 'Amounts, closing times, pauses and final trades.', 'limit, cutoff, pause, reverse, minimum, final', 'reference'),
  page('rules', 'fair-play', 'Fair play', 'What is not allowed, and what we can really do about it.', 'insider, manipulation, wash trading, fake, conduct, report, team', 'risk'),
  page('rules', 'who-can-use-probex', 'Who can use Probex', 'Age, your local rules, countries, and what Probex does not claim to be.', 'age, country, licence, license, regulation, legal, eligibility, advice', 'risk'),

  page('developers', 'architecture', 'Architecture', 'What runs where, and which part holds the truth.', 'database, next.js, stack, system'),
  page('developers', 'circle-and-arc', 'Built with Circle and Arc', 'The Circle and Arc tools, SDKs and resources Probex uses.', 'circle, arc, modular wallets, sdk, usdc, faucet'),
  page('developers', 'contracts', 'Contracts and addresses', 'Every live contract, on mainnet and on testnet.', 'address, factory, router, oracle, explorer'),
  page('developers', 'contract-reference', 'Contract reference', 'The main functions, states and events.', 'abi, function, event, solidity, viem', 'reference'),
  page('developers', 'read-data', 'Read Probex data', 'Read markets from Arc, and what our own routes offer.', 'api, json, endpoint, integrate', 'reference'),
  page('developers', 'mainnet-resources', 'Arc network', 'Chain settings, USDC details and official Arc links.', 'rpc, chain id, 5042002, 5042, explorer, network', 'reference'),

  page('trust', 'security-and-risks', 'Security and risks', 'What could go wrong, said plainly.', 'audit, risk, bug, unaudited', 'risk'),
  page('trust', 'who-controls-what', 'Who controls what', 'Every role, and what it can and cannot do.', 'admin, role, owner, treasury, arbiter, pause', 'risk'),
  page('trust', 'arc-mainnet', 'Trading on Arc mainnet', 'Real USDC: how orders, limits, results, disputes and payouts work, and what you can lose.', 'mainnet, real usdc, limit, terms, order, match, audit', 'risk'),

  page('project', 'roadmap', 'Roadmap', 'What is live, what we are working on, and what comes later.', 'plan, future, next, milestones', 'reference'),
  page('project', 'revenue-model', 'Revenue model', 'How Probex earns today, and what we plan.', 'business, fees, income, monetization, money', 'planned'),
  page('project', 'updates', 'Updates', 'What we shipped, by date.', 'changelog, release, news', 'reference'),
  page('project', 'faq', 'Questions and answers', 'Short answers to what people ask most.', 'faq, help, question', 'reference'),
  page('project', 'glossary', 'Glossary', 'Every special word, explained in one sentence.', 'definitions, terms, meaning', 'reference'),
  page('project', 'older-markets', 'Older markets', 'The first version of Probex, and how to claim from it.', 'follow, fade, v1, archived, legacy', 'reference'),
];

export const docsArticleMap = new Map(docsArticles.map((article) => [article.slug, article]));

export function getDocsHref(slug: string) {
  return slug ? `/docs/${slug}` : '/docs';
}

export function getAdjacentDocsArticles(slug: string) {
  const index = docsArticles.findIndex((article) => article.slug === slug);
  return {
    previous: index > 0 ? docsArticles[index - 1] : undefined,
    next: index >= 0 && index < docsArticles.length - 1 ? docsArticles[index + 1] : undefined,
  };
}
