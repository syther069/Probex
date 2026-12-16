import { describe, expect, it } from 'vitest';
import { canonicalPriceWording, priceContentConflicts } from '@/lib/x-intents-price-terms';
import { priceTermsConflicts } from '@/lib/x-intents-source-terms';
import { validateWording } from '@/lib/x-intents-rules';

// The audited oracle: BTC at or above $100,000 at 2026-12-31 00:00 UTC (19:00 EST on December 30).
const ORACLE = { symbol: 'BTC', threshold: 100_000, deadlineTime: '2026-12-31T00:00:00.000Z' };
const RULE = 'YES if the CoinGecko BTC/USD price is at or above $100,000 at 00:00 UTC on December 31, 2026. NO otherwise.';
const conflicts = (question: string, rule = RULE) => priceContentConflicts({ ...ORACLE, question, rule });
const q = (when: string) => `Will Bitcoin be at or above $100,000 at ${when}?`;

describe('priceContentConflicts: the audited acceptances', () => {
  it('rejects the right time on the wrong year', () => {
    expect(conflicts(q('00:00 UTC on December 31, 2027'))).toEqual([expect.stringMatching(/2027-12-31.*2026-12-31/)]);
  });

  it('reads a lower-case utc as UTC and rejects the wrong hour', () => {
    expect(conflicts(q('09:00 utc on December 31, 2026'))).toEqual([expect.stringMatching(/09:00 UTC.*00:00 UTC/)]);
  });

  it('converts an Eastern time and rejects one that is not the oracle moment', () => {
    // 09:00 ET on December 31 is 14:00 UTC; the oracle reads at 00:00 UTC (19:00 ET on December 30).
    expect(conflicts(q('09:00 ET on December 31, 2026')).join(' ')).toMatch(/09:00 ET.*19:00 ET/);
  });
});

describe('priceContentConflicts: equivalent descriptions stay accepted', () => {
  it('accepts the oracle moment written as the UTC time and date', () => {
    expect(conflicts(q('00:00 UTC on December 31, 2026'))).toEqual([]);
    // "midnight" is refused since the independent audit (phase 7): it can mean the start or the end of the day.
    expect(conflicts(q('midnight UTC on Dec 31')).join(' ')).toMatch(/"midnight" is ambiguous/);
    expect(conflicts(q('2026-12-31T00:00:00Z'))).toEqual([]);
    expect(conflicts(q('00:00 (UTC) on 31 December 2026'))).toEqual([]);
  });

  it('accepts a local time and its local date when they are the same moment', () => {
    expect(conflicts(q('7:00 PM ET on December 30, 2026 (00:00 UTC on December 31, 2026)'))).toEqual([]);
    expect(conflicts(q('00:00 UTC on December 31, 2026 (19:00 EST December 30)'))).toEqual([]);
    expect(conflicts(q('00:00 UTC on December 31, 2026 (8:00 a.m. SGT)'))).toEqual([]);
  });

  it('uses daylight time for ET in summer', () => {
    const summer = { ...ORACLE, deadlineTime: '2026-07-01T12:00:00.000Z' };
    const rule = 'YES if the CoinGecko BTC/USD price is at or above $100,000 at 12:00 UTC on July 1, 2026. NO otherwise.';
    expect(priceContentConflicts({ ...summer, question: q('12:00 UTC (08:00 ET) on July 1, 2026'), rule })).toEqual([]);
    expect(priceContentConflicts({ ...summer, question: q('12:00 UTC (07:00 ET) on July 1, 2026'), rule })).not.toEqual([]);
  });
});

describe('priceContentConflicts: contradictions and ambiguity', () => {
  it('rejects a time with no time zone', () => {
    expect(conflicts(q('00:00 on December 31, 2026')).join(' ')).toMatch(/no time zone/);
    expect(conflicts(q('midnight on December 31, 2026')).join(' ')).toMatch(/"midnight" is ambiguous/);
  });

  it('rejects a UTC time whose stated date is only right in another zone', () => {
    // 00:00 UTC on December 30 is a day early, even though the ET aside is the oracle's ET date.
    expect(conflicts(q('00:00 UTC on December 30, 2026 (19:00 ET)')).join(' ')).toMatch(/12-30/);
  });

  it('rejects another asset, another dollar amount and an impossible clock', () => {
    expect(conflicts('Will Ethereum be at or above $100,000 at 00:00 UTC on December 31, 2026?').join(' ')).toMatch(/ETH/);
    expect(conflicts(q('00:00 UTC on December 31, 2026'), RULE.replace('NO otherwise.', 'NO if it is below $95,000.')).join(' '))
      .toMatch(/\$95,000/);
    expect(conflicts(q('13:00 PM UTC on December 31, 2026')).join(' ')).toMatch(/13:00 PM/);
  });

  it('runs inside priceTermsConflicts, which publication uses', () => {
    expect(priceTermsConflicts({ ...ORACLE, question: q('00:00 UTC on December 31, 2027'), rule: RULE, sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com' }))
      .toEqual([expect.stringMatching(/2027/)]);
  });
});

describe('validateWording runs the price checks at creation and on edits', () => {
  const base = { kind: 'price' as const, ifUnclear: 'NO', sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', ...ORACLE };
  it('refuses each audited case and accepts the canonical wording', () => {
    for (const when of ['00:00 UTC on December 31, 2027', '09:00 utc on December 31, 2026', '09:00 ET on December 31, 2026']) {
      const r = validateWording({ ...base, question: q(when), rule: RULE }, { network: 'testnet' });
      expect(r.ok, when).toBe(false);
    }
    const canon = canonicalPriceWording(ORACLE)!;
    expect(validateWording({ ...base, ...canon }, { network: 'testnet' })).toEqual({ ok: true });
  });
});

describe('canonicalPriceWording', () => {
  it('writes the question and rule from the oracle parameters', () => {
    expect(canonicalPriceWording(ORACLE)).toEqual({
      question: 'Will Bitcoin (BTC) be at or above $100,000 at 00:00 UTC on December 31, 2026?',
      rule: 'YES if the CoinGecko USD price of BTC is at or above $100,000 at 00:00 UTC on December 31, 2026 (2026-12-31T00:00:00Z). NO otherwise.',
    });
    expect(canonicalPriceWording({ symbol: 'ETH', threshold: 3250.5, deadlineTime: '2027-01-02T15:30:00Z' })?.question)
      .toBe('Will Ethereum (ETH) be at or above $3,250.5 at 15:30 UTC on January 2, 2027?');
  });

  it('gives nothing without a known asset, a positive threshold or an exact time', () => {
    expect(canonicalPriceWording({ ...ORACLE, symbol: 'NVDA' })).toBeNull();
    expect(canonicalPriceWording({ ...ORACLE, threshold: 0 })).toBeNull();
    expect(canonicalPriceWording({ ...ORACLE, deadlineTime: null })).toBeNull();
  });

  it('produces wording with no conflicts', () => {
    const c = canonicalPriceWording(ORACLE)!;
    expect(priceContentConflicts({ ...ORACLE, ...c })).toEqual([]);
  });
});

// Independent audit, phase 7: oracle BTC at or above $50,000 at 2026-12-31T00:00:00Z.
describe('priceContentConflicts: independent audit (phase 7)', () => {
  const AUDIT = { symbol: 'BTC', threshold: 50_000, deadlineTime: '2026-12-31T00:00:00.000Z' };
  const RULE50 = 'YES if the CoinGecko USD price of BTC is at or above $50,000 at 00:00 UTC on December 31, 2026 (2026-12-31T00:00:00Z). NO otherwise.';
  const audit = (question: string, rule = RULE50) => priceContentConflicts({ ...AUDIT, question, rule });
  const t50 = (when: string) => `Will Bitcoin be at or above $50,000 at ${when}?`;

  it('rejects the two audited titles', () => {
    expect(audit(t50('00:00:59 UTC Dec 31, 2026')).join(' ')).toMatch(/00:00:59 UTC.*00:00:00 UTC/);
    expect(audit(t50('00:00 UTC 01/01/2027')).join(' ')).toMatch(/2027-01-01.*2026-12-31/);
  });

  it('compares seconds: an exact :00 is accepted, any other second is not', () => {
    expect(audit(t50('00:00:00 UTC on December 31, 2026'))).toEqual([]);
    expect(audit(t50('00:00:00.000Z on 2026-12-31'))).toEqual([]);
    expect(audit(t50('2026-12-31T00:00:30Z')).join(' ')).toMatch(/00:00:30 UTC/);
    expect(audit(t50('12:00:01 AM UTC on December 31, 2026')).join(' ')).toMatch(/00:00:01 UTC/);
  });

  it('reads numeric dates: day-first or month-first only when one reading fits, an ambiguous one is refused', () => {
    expect(audit(t50('00:00 UTC on 31/12/2026'))).toEqual([]);
    expect(audit(t50('00:00 UTC on 12/31/2026'))).toEqual([]);
    expect(audit(t50('00:00 UTC on 2026/12/31'))).toEqual([]);
    expect(audit(t50('00:00 UTC on 31.12.2026'))).toEqual([]);
    expect(audit(t50('00:00 UTC on 30/12/2026')).join(' ')).toMatch(/2026-12-30.*2026-12-31/);
    // 01/02/2027: January 2 or February 1. Neither is the oracle date, and the text is ambiguous anyway.
    expect(audit(t50('00:00 UTC on 01/02/2027')).join(' ')).toMatch(/ambiguous date "01\/02\/2027"/);
    expect(audit(t50('00:00 UTC on 12/31')).join(' ')).toMatch(/year/);
  });

  it('reads ISO timestamps and numeric offsets', () => {
    expect(audit(t50('2026-12-31T00:00:00Z'))).toEqual([]);
    expect(audit(t50('2026-12-31T00:00:00+00:00'))).toEqual([]);
    expect(audit(t50('2026-12-31T05:30:00+05:30'))).toEqual([]);
    expect(audit(t50('19:00 UTC-5 on December 30, 2026'))).toEqual([]);
    expect(audit(t50('19:00 GMT-05:00 on December 30, 2026'))).toEqual([]);
    expect(audit(t50('2026-12-31T00:00:00-05:00')).join(' ')).toMatch(/00:00 UTC-05:00.*19:00 UTC-05:00/);
  });

  it('applies daylight time to a named zone (no DST in late December; New York is UTC-5)', () => {
    expect(audit(t50('7 PM ET on December 30, 2026'))).toEqual([]);
    expect(audit(t50('7 PM EDT on December 30, 2026')).join(' ')).toMatch(/19:00 EDT/);
  });

  it('refuses wording with no single moment', () => {
    expect(audit(t50('midnight UTC on Dec 31, 2026')).join(' ')).toMatch(/"midnight" is ambiguous/);
    expect(audit('Will Bitcoin close at or above $50,000 on December 30, 2026?').join(' ')).toMatch(/"close" .*no single moment|2026-12-30/);
    expect(audit(t50('the end of day UTC on December 30, 2026')).join(' ')).toMatch(/"end of day"/);
  });

  it('refuses contradictory timestamps in one text', () => {
    expect(audit(t50('00:00 UTC on December 31, 2026'), `${RULE50.replace('(2026-12-31T00:00:00Z)', '(2026-12-31T01:00:00Z)')}`).join(' ')).toMatch(/01:00 UTC/);
  });

  it('checks the threshold however it is written, to the cent', () => {
    expect(audit('Will Bitcoin be at or above 50,000 USD at 00:00 UTC on December 31, 2026?')).toEqual([]);
    expect(audit('Will Bitcoin be at or above 50,000.01 USD at 00:00 UTC on December 31, 2026?').join(' ')).toMatch(/50,000\.01 USD/);
    expect(audit('Will Bitcoin be at or above $50.5k at 00:00 UTC on December 31, 2026?').join(' ')).toMatch(/\$50\.5k/);
    expect(audit('Will Bitcoin be at or above US$49,999.99 at 00:00 UTC on December 31, 2026?').join(' ')).toMatch(/49,999\.99/);
  });

  it('the canonical wording from the oracle parameters always passes, including for every ladder step', () => {
    for (const threshold of [50_000, 52_500.5, 0.25]) {
      for (const deadlineTime of ['2026-12-31T00:00:00.000Z', '2027-03-08T14:30:00.000Z', '2027-07-04T23:59:00.000Z']) {
        const w = canonicalPriceWording({ symbol: 'BTC', threshold, deadlineTime })!;
        expect(priceContentConflicts({ symbol: 'BTC', threshold, deadlineTime, ...w })).toEqual([]);
      }
    }
  });

  it('an oracle moment with seconds is written with them', () => {
    const w = canonicalPriceWording({ symbol: 'ETH', threshold: 4000, deadlineTime: '2026-12-31T00:00:30.000Z' })!;
    expect(w.question).toContain('00:00:30 UTC');
    expect(priceContentConflicts({ symbol: 'ETH', threshold: 4000, deadlineTime: '2026-12-31T00:00:30.000Z', ...w })).toEqual([]);
  });
});
