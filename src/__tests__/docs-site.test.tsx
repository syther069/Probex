import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ usePathname: () => '/docs/x-intents', useRouter: () => ({ push: () => {} }) }));

import DocsArticlePage from '@/components/docs/DocsArticlePage';
import DocsSidebar from '@/components/docs/DocsSidebar';
import { GAS_RESERVE_USDC } from '@/lib/account/reserve';
import { V2_1_EVENT_LIVENESS_SECONDS, V2_1_NEW_EVENT_POLICY, V2_1_TRADING_CUTOFF_SECONDS } from '@/lib/contracts-v2_1';
import { docsArticles, docsSections, getDocsHref } from '@/lib/docs-config';
import { getDocsArticle, getDocsSearchIndex } from '@/lib/docs-content';
import { estimateShares } from '@/lib/docs-payout';
import { DOCS_FLOWS, ROADMAP, SETTLEMENT_TIMES } from '@/lib/docs-visuals';
import { BIO_MAX } from '@/lib/profile-rules';
import { BRIDGE_ENABLED } from '@/lib/links';
import { MIN_TRADE_USDC } from '@/lib/trade-limits';
import { SLIPPAGE_LABEL } from '@/lib/v2-trade-ui';
import { DRAFT_EXPIRY_MS, MIN_CONCENTRATION_SAMPLE } from '@/lib/x-intents-rules';
import { MAX_TOPICS, SCAN_LOOKBACK_HOURS, samplePosts } from '@/lib/x-intents-scan';
import nextConfig from '../../next.config.mjs';
import deployment from '../../deployments/arc-5042002-v2_1.json';

const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const DIR = 'content/docs';
const bodies = new Map(docsArticles.map((a) => [a.slug, read(`${DIR}/${a.slug || 'index'}.md`)]));
const all = [...bodies.entries()];
const page = (slug: string) => renderToStaticMarkup(<DocsArticlePage {...getDocsArticle(slug)!} />);
const text = (slug: string) => page(slug).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

describe('the docs site', () => {
  it('has one file for each page, one page for each file, and no empty section', () => {
    expect(readdirSync(DIR).sort()).toEqual(docsArticles.map((a) => `${a.slug || 'index'}.md`).sort());
    expect(new Set(docsArticles.map((a) => a.slug)).size).toBe(docsArticles.length);
    for (const s of docsSections) expect(docsArticles.some((a) => a.section === s.id), s.id).toBe(true);
    for (const a of docsArticles) expect(docsSections.some((s) => s.id === a.section), a.slug).toBe(true);
  });

  it.each(docsArticles.map((a) => a.slug))('page "%s" renders, with no block left as text', (slug) => {
    const html = page(slug);
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).not.toContain(':::');
    expect(text(slug)).not.toMatch(/\{(Live|Planned|Built|Exploring|In progress)|TODO|lorem ipsum|\*\*/i);
    // Every heading in the contents list has its target on the page, and no id is used twice.
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    for (const h of getDocsArticle(slug)!.headings) expect(ids, `${slug}#${h.id}`).toContain(h.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('links only to pages, files and sections that exist', async () => {
    const redirects = await nextConfig("").redirects!();
    const site = new Set(['/', '/markets', '/portfolio', '/analytics', '/profile', '/support', '/status', '/terms', '/privacy', '/whitepaper', '/ai-leaderboard', '/oracle-rules-event-v2.json']);
    for (const [slug] of all) {
      for (const [, raw] of page(slug).matchAll(/href="([^"]+)"/g)) {
        const [path, hash] = raw.split('#');
        if (!path || /^https?:/.test(path)) continue;
        const target = docsArticles.find((a) => getDocsHref(a.slug) === path);
        expect(target !== undefined || site.has(path), `${slug} -> ${raw}`).toBe(true);
        if (hash && target) expect(getDocsArticle(target.slug)!.headings.map((h) => h.id), `${slug} -> ${raw}`).toContain(hash);
      }
    }
    // Repository links name files that are in the repository.
    for (const [slug, body] of all) {
      for (const [, file] of body.matchAll(/github\.com\/syther069\/Probex\/blob\/main\/([^)\s#]+)/g)) expect(existsSync(file), `${slug}: ${file}`).toBe(true);
    }
    for (const r of redirects) if (r.destination.startsWith('/docs')) expect(docsArticles.some((a) => getDocsHref(a.slug) === r.destination), r.source).toBe(true);
  });

  it('keeps every old address working', async () => {
    const redirects = await nextConfig("").redirects!();
    const old = ['how-it-works', 'getting-started', 'first-prediction', 'follow-vs-fade', 'odds-and-payouts', 'market-lifecycle', 'resolution-and-claims',
      'ai-signals', 'contracts', 'api', 'security-and-risks', 'glossary', 'mainnet-resources', 'arc-mainnet'];
    for (const slug of old) {
      expect(docsArticles.some((a) => a.slug === slug) || redirects.some((r) => r.source === `/docs/${slug}`), slug).toBe(true);
    }
    expect(redirects).toContainEqual({ source: '/guide', destination: '/docs/first-trade', permanent: false });
  });

  it('search finds a page by a word from its text', () => {
    const find = (q: string) => getDocsSearchIndex().filter((r) => r.searchText.includes(q)).map((r) => r.href);
    expect(find('modular wallets')).toContain('/docs/circle-and-arc');
    expect(find('red team')).toContain('/docs/how-ai-forecasts-work');
  });
});

describe('what the docs say is true', () => {
  it('names only addresses that are in the deployment records', () => {
    const mainnet = JSON.parse(read('deployments/arc-5042-exchange-opening.json'));
    const known = new Set([...`${JSON.stringify(deployment)} ${JSON.stringify(mainnet)}`.matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)].map((m) => m[0].toLowerCase()));
    // The first contract and the settled example market.
    for (const a of ['0x4f33115a18fe6a181be98610ddde3fab71efabed', '0xd100145e397016da38aa615acfec9a08f05b797d']) known.add(a);
    for (const [slug, body] of all) {
      for (const [a] of body.matchAll(/0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/g)) expect(known.has(a.toLowerCase()), `${slug}: ${a}`).toBe(true);
    }
    // The contract with real money is on both pages, and every wallet with a role in it is named.
    for (const slug of ['contracts', 'arc-mainnet']) expect(bodies.get(slug), slug).toContain(mainnet.exchange);
    for (const role of ['admin', 'arbiter', 'operator', 'proposer', 'pauser', 'treasury']) expect(bodies.get('who-controls-what'), role).toContain(mainnet.wallets[role]);
    for (const name of ['factory', 'router', 'settlementOracle', 'feeController', 'categoryRegistry', 'oraclePolicyRegistry'] as const) {
      expect(bodies.get('contracts')).toContain(deployment.contracts[name]);
    }
  });

  it('keeps the old product on its own page', () => {
    for (const [slug, body] of all) {
      if (slug === 'older-markets' || slug === 'glossary' || slug === 'updates') continue;
      expect(body, slug).not.toMatch(/\bFade\b|\bstak(e|es|ed|ing)\b|pari-mutuel|claimWinnings/i);
    }
  });

  it('gives one address for the site, and names the old one only to say that it moved', () => {
    for (const [slug, body] of all) if (slug !== 'accounts' && slug !== 'updates') expect(body, slug).not.toContain('arc-signal.xyz');
    expect(bodies.get('security-and-risks')).toContain('https://theprobex.xyz');
    for (const f of ['README.md', 'TERMS.md']) expect(read(f), f).not.toContain('arc-signal.xyz');
  });

  it('says nothing about the private console, jobs or owners', () => {
    for (const [slug, body] of all) expect(body, slug).not.toMatch(/desk-|probex-console|\/api\/cron|\/api\/ops|0x846CA0B4|0x2585082f|0x1859b392|PRIVATE_KEY|syther257/i);
  });

  it('quotes code exactly as it is in the repository', () => {
    let quotes = 0;
    for (const [slug, body] of all) {
      for (const [, file, code] of body.matchAll(/^:::code (\S+)\n([\s\S]*?)\n:::$/gm)) {
        quotes += 1;
        const flat = (s: string) => s.split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
        // "// ..." stands for lines left out.
        for (const part of code.split(/^\s*\/\/ \.\.\.$/m)) expect(flat(read(file)), `${slug}: ${file}`).toContain(flat(part));
      }
    }
    expect(quotes).toBeGreaterThan(8);
  });

  it('gives the times, fees and limits the code uses', () => {
    const minutes = (s: bigint) => `${s / 60n} minutes`;
    expect(text('price-markets')).toContain(`${minutes(V2_1_TRADING_CUTOFF_SECONDS.crypto)} before`);
    expect(text('event-markets')).toContain(`${minutes(V2_1_TRADING_CUTOFF_SECONDS.event)} before`);
    expect(text('event-markets')).toContain(`${V2_1_NEW_EVENT_POLICY.livenessSeconds / 3600n} hours`);
    expect(text('event-markets')).toContain(`${V2_1_EVENT_LIVENESS_SECONDS / 3600n} hours`);
    expect(SETTLEMENT_TIMES.event.dispute).toBe(Number(V2_1_NEW_EVENT_POLICY.livenessSeconds));
    expect(SETTLEMENT_TIMES.price.cutoff).toBe(Number(V2_1_TRADING_CUTOFF_SECONDS.crypto));
    const fees = read('src/contracts/v2_1/ProtocolFeeControllerV2_1.sol');
    expect(fees).toContain('MAX_PROTOCOL_FEE_BPS = 200;');
    expect(fees).toContain('MAX_LP_FEE_BPS = 300;');
    expect(fees).toContain('MIN_CHANGE_DELAY = 2 days;');
    expect(read('.env.mainnet.example')).toMatch(/^PROTOCOL_FEE_BPS=50$[\s\S]*^LP_FEE_BPS=100$/m);
    for (const slug of ['fees-and-limits', 'revenue-model']) for (const s of ['0.5%', '1%', '2%', '3%', '2 days']) expect(text(slug), slug).toContain(s);
    expect(text('fees-and-limits')).toContain(SLIPPAGE_LABEL);
    expect(text('fees-and-limits')).toContain(`${Number(GAS_RESERVE_USDC) / 1e6} USDC`);
    expect(text('fees-and-limits')).toContain(`${Number(deployment.limits.maxMarketCollateral) / 1e6 / 1000},000 USDC`);
    // 100,000 USDC of buys: the router takes the fee out of the amount paid.
    expect(text('revenue-model')).toContain(`${(100_000 - 100_000 / 1.005).toFixed(2)} USDC`);
    expect(text('profile')).toContain(`${BIO_MAX} characters`);
  });

  it('does not offer the bridge while it is switched off', () => {
    expect(BRIDGE_ENABLED).toBe(false);
    for (const [slug, body] of all) expect(body, slug).not.toMatch(/bridge kit|bridge-kit|bridge usdc|cctp/i);
    expect(JSON.stringify(DOCS_FLOWS)).not.toMatch(/bridge|cctp/i);
  });

  it('gives the rules the code and the public rules file use', () => {
    const rules = JSON.parse(read('public/oracle-rules-event-v2.json'));
    const trading = text('trading-rules');
    expect(trading).toContain(`${V2_1_TRADING_CUTOFF_SECONDS.event / 60n} minutes`);
    expect(trading).toContain(`${V2_1_TRADING_CUTOFF_SECONDS.crypto / 60n} minutes`);
    expect(trading).toContain(`${MIN_TRADE_USDC / 1_000_000n} USDC`);
    expect(trading).toContain(`${Number(deployment.limits.maxMarketCollateral) / 1e6 / 1000},000 USDC`);
    expect(trading).toContain(SLIPPAGE_LABEL);
    const market = text('market-rules');
    expect(rules.process.proposalWindow).toMatch(/^7 days/);
    expect(market).toContain('up to 7 days');
    expect(rules.unclear).toContain('0.50 USDC, which is not a refund');
    for (const slug of ['rules', 'market-rules']) expect(text(slug), slug).toMatch(/0\.50 USDC[^.]*\.? [^.]*not a refund/i);
    expect(market).toContain('Times are in UTC');
    // The contracts have no list of wallets that may not trade.
    for (const f of readdirSync('src/contracts/v2_1').filter((x) => x.endsWith('.sol'))) expect(read(`src/contracts/v2_1/${f}`), f).not.toMatch(/blacklist|denylist|blockedWallet/i);
    expect(text('fair-play')).toMatch(/cannot[\s\S]*block a wallet/i);
    expect(text('fair-play')).toMatch(/no rule yet/i);
    expect(text('who-can-use-probex')).toMatch(/do not claim a licence/i);
  });

  it('describes X Intents as the code does', () => {
    const how = text('how-x-intents-work');
    expect(how).toContain(`last ${SCAN_LOOKBACK_HOURS} hours`);
    expect(how).toContain(`up to ${MAX_TOPICS} topics`);
    expect(how).toContain(`about ${samplePosts({})} posts`);
    expect(how).toContain(`${MIN_CONCENTRATION_SAMPLE} posts`);
    expect(how).toContain(`${DRAFT_EXPIRY_MS / 3_600_000} hours`);
  });

  it('is open about what is not live, and ends the revenue page by saying it will change', () => {
    expect(text('how-ai-forecasts-work')).toMatch(/one model family/);
    expect(text('who-controls-what')).toMatch(/same wallet/);
    expect(text('security-and-risks')).toMatch(/not had an external audit/);
    expect(bodies.get('revenue-model')!.trim().split('\n## ').at(-1)).toMatch(/^This plan will change/);
    expect(ROADMAP.map((s) => s.label)).toEqual(['Live now', 'Next', 'Later']);
    // The README and the whitepaper name the same steps.
    for (const file of ['README.md', 'WHITEPAPER.md']) for (const step of [/quoting engine/i, /\bAPI\b/, /price feed/i, /many answers/i, /external audit/i]) expect(read(file), `${file} ${step}`).toMatch(step);
  });
});

describe('docs in the rest of the site', () => {
  const sources = (readdirSync('src', { recursive: true }) as string[])
    .map((f) => `src/${f.replace(/\\/g, '/')}`)
    .filter((f) => f.endsWith('.tsx') && !f.includes('__tests__'))
    .map((f) => [f, read(f)] as const);

  it('links straight to docs pages that exist, never to the old guide address', () => {
    let links = 0;
    for (const [file, code] of sources) {
      expect(code, file).not.toMatch(/['"]\/guide['"]/);
      for (const [, path] of code.matchAll(/['"](\/docs(?:\/[a-z0-9-]+)?)(?:#[a-z0-9-]+)?['"]/g)) {
        links += 1;
        expect(docsArticles.some((a) => getDocsHref(a.slug) === path), `${file}: ${path}`).toBe(true);
      }
    }
    expect(links).toBeGreaterThan(10);
  });

  it('uses only spacing sizes that Tailwind 3 has, so no box loses its padding', () => {
    for (const [file, code] of sources) expect(code, file).not.toMatch(/[\s"'`:](?:p|m|gap|space)[xytrbl]?(?:-[xy])?-(?:[4-9]|\d\d)\.5\b/);
  });

  it('has no contents list beside the article on a computer', () => {
    // The one list left is the folded one for phones and tablets.
    expect(page('settlement').match(/On this page/g)).toHaveLength(1);
    expect(page('settlement')).toMatch(/<details class="[^"]*lg:hidden/);
  });
});

describe('docs visuals', () => {
  it('the payout calculator agrees with the pool formula of the contract on a deep pool', () => {
    // PredictionMarketAMMV2_1.quoteExactInput: out = reserveOut * in * (1 - fee) / (reserveIn + in * (1 - fee)).
    for (const [price, usdc] of [[0.2, 10], [0.5, 25], [0.85, 100]]) {
      const depth = 1e12;
      const pairs = usdc / 1.005;
      const eff = pairs * 0.99;
      const yesReserve = depth * (1 - price);
      const noReserve = depth * price;
      const exact = pairs + (yesReserve * eff) / (noReserve + eff);
      expect(estimateShares(usdc, price)).toBeCloseTo(exact, 4);
    }
    expect(estimateShares(0, 0.5)).toBe(0);
    // The worked example of Probex 101: 10 USDC at 40 cents.
    expect(text('probex-101')).toContain(`about ${estimateShares(10, 0.4).toFixed(1)} YES shares`);
  });

  it('every step of a flow has a title and a text', () => {
    for (const flow of Object.values(DOCS_FLOWS)) {
      expect(flow.steps.length).toBeGreaterThan(2);
      for (const s of flow.steps) expect(s.title && s.text && s.who, flow.label).toBeTruthy();
    }
  });

  it('the sidebar opens the section of the current page and marks the page', () => {
    const html = renderToStaticMarkup(<DocsSidebar />);
    expect(html.match(/aria-expanded="true"/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>[\s\S]{0,200}What X Intents are/);
  });
});
