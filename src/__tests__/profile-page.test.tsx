import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/useMarketClaim', () => ({ claimLabel: () => 'Claim' }));
import { ARCSIGNAL_ABI } from '@/lib/contracts';
import { factsOf } from '@/lib/market-facts';
import { draftOf, emptyDraft, NOTHING_PUBLIC } from '@/lib/profile-rules';
import type { SerializableMarket } from '@/lib/types';
import ProfileFields from '@/components/profile/ProfileFields';
import ProfileIdentity from '@/components/profile/ProfileIdentity';
import PublicProfileView from '@/components/profile/PublicProfileView';
import TradeHistory from '@/components/profile/TradeHistory';
import VisibilitySwitches from '@/components/profile/VisibilitySwitches';

const A = '0xAbCdEf1111111111111111111111111111111111';
const nothing = () => undefined;
const html = renderToStaticMarkup;
const text = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');

describe('identity', () => {
  const full = { address: A, username: 'sythe', bio: 'Line one\n<img src=x onerror=alert(1)>', avatarUrl: null, xHandle: 'probex_x', discordName: 'sythe.dc' };
  it('writes everything as plain text and says the X and Discord names are not verified', () => {
    const out = html(<ProfileIdentity {...full} />);
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).toContain('whitespace-pre-line');
    expect(out).not.toMatch(/href="[^"]*(x\.com|discord)/);
    expect(text(out).match(/not verified/gi)).toHaveLength(2);
    expect(text(out)).toContain('@probex_x');
  });
  it('shows the short address when there is no name', () => {
    expect(text(html(<ProfileIdentity {...full} username={null} />))).toContain('0xAbCd…1111');
  });
});

describe('the edit form', () => {
  const form = (over = {}) => html(<ProfileFields draft={{ ...emptyDraft(), ...over }} errors={{}} address={A} onChange={nothing} onPhoto={nothing} uploading={false} />);
  it('counts the bio live, the way people see characters', () => {
    expect(text(form())).toContain('0 / 300');
    expect(text(form({ bio: '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'.repeat(3) }))).toContain('3 / 300');
    const tooLong = form({ bio: 'a'.repeat(301) });
    expect(text(tooLong)).toContain('301 / 300');
    expect(tooLong).toMatch(/aria-invalid="true"/);
    // The browser would cut an emoji in half and count differently.
    expect(form()).not.toMatch(/maxlength/i);
  });
  it('has the fields the owner asked for and says the email stays private', () => {
    const out = text(form());
    for (const part of ['Username', 'Bio', 'X username', 'Discord username', 'Email', 'Only you see this', 'Upload photo']) expect(out).toContain(part);
  });
  it('starts from a stored or an old profile', () => {
    expect(draftOf({ username: 'old', bio: 'b', avatarUrl: '' })).toEqual({ ...emptyDraft(), username: 'old', bio: 'b' });
  });
});

describe('what others see', () => {
  const out = html(<VisibilitySwitches value={NOTHING_PUBLIC} onChange={nothing} />);
  it('is four separate choices, all off, in plain words', () => {
    expect(out.match(/role="switch"/g)).toHaveLength(4);
    expect(out.match(/aria-checked="false"/g)).toHaveLength(4);
    for (const label of ['Name, photo and bio', 'Open positions', 'Trades and history', 'X and Discord names']) expect(text(out)).toContain(label);
  });
  it('says that trades on a blockchain are public anyway, and that the email never is', () => {
    expect(text(out)).toMatch(/blockchain are public anyway/i);
    expect(text(out)).toMatch(/only controls what Probex shows/i);
    expect(text(out)).toMatch(/email is never shown/i);
  });
});

const market = { marketId: `0x${'1'.repeat(64)}`, protocolVersion: 2, category: 'ECONOMICS', question: 'Will the Fed cut rates?', resolutionTime: 1_800_000_000, followPool: '1', fadePool: '0', resolved: true, status: 'RESOLVED', outcome: 'FOLLOW' } as unknown as SerializableMarket;
const entry = {
  marketId: 'm', marketAddress: '0x1', side: 'YES', status: 'claimed', result: 'YES', sides: [], paidRaw: '10000000', receivedRaw: '13266830', valueRaw: '0', pnlRaw: '3266830', final: true, known: true,
  firstAt: 1_796_810_521, lastAt: 1_796_810_521, lastBlock: 1, facts: factsOf(market),
  trades: [{ kind: 'buy', side: 'YES', tokensRaw: '13266830', usdcRaw: '10000000', hash: `0x${'a'.repeat(64)}`, block: 1, at: 1_796_810_521 }],
};

describe('trades and history', () => {
  const out = html(<TradeHistory entries={[entry] as never} explorer="https://explorer.test" />);
  it('shows each market with its side, money, result and transactions', () => {
    for (const part of ['Will the Fed cut rates?', 'Claimed', 'YES', '$10.00', '$13.27', '+$3.27', 'Bought', 'Dec 9, 2026']) expect(text(out)).toContain(part);
    expect(out).toContain(`https://explorer.test/tx/0x${'a'.repeat(64)}`);
  });
  it('talks about nobody in particular, so it reads right on somebody else\'s page', () => {
    expect(text(out)).not.toMatch(/\byou(r)?\b/i);
  });
});

describe('the public page', () => {
  const page = (profile: Parameters<typeof PublicProfileView>[0]['profile']) => html(<PublicProfileView address={A} profile={profile} record={null} />);
  it('shows only a short address when nothing is shared', () => {
    const out = page(null);
    expect(text(out)).toContain('0xAbCd…1111');
    expect(out).not.toContain(A);
    expect(text(out)).toMatch(/nothing here is shared/i);
    // One sentence for both cases: it must not say which one it is.
    expect(text(out)).toMatch(/private or has not been created/i);
  });
  it('shows the parts that are on and does not mention the others', () => {
    const out = text(page({ positions: false, history: false, links: { xHandle: 'probex_x', discordName: null } }));
    expect(out).toContain('@probex_x');
    expect(out).not.toMatch(/bio|discord|positions|history|email|hidden/i);
    expect(out).toContain('0xAbCd…1111');
  });
});

describe('nothing asks the wallet or keeps polling', () => {
  const files = ['src/app/profile/ProfileClient.tsx', 'src/components/profile/ProfileEditor.tsx', 'src/hooks/useOwnProfile.ts', 'src/components/profile/PublicProfileView.tsx'];
  it.each(files)('%s', (file) => {
    const code = readFileSync(file, 'utf8');
    expect(code).not.toMatch(/useWriteContract|writeContract|sendTransaction|signMessage|setProfileCalls|\.send\(/);
    expect(code).not.toMatch(/setInterval|refetchInterval|refreshMs/);
  });
});

describe('the first contract', () => {
  it('keeps its profile event in the ABI: /api/cron/index decodes every log and stops at one it does not know', () => {
    expect(ARCSIGNAL_ABI.some((item) => item.type === 'event' && item.name === 'ProfileUpdated')).toBe(true);
  });
});
