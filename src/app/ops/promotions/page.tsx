import PromotionReview from './PromotionReview';

export const metadata = { title: 'Market promotions | Probex ops', robots: { index: false, follow: false } };

export const dynamic = 'force-dynamic';

/** The seed liquidity promote-live-markets uses (ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC, default 25). */
function seedUsdc() {
  const n = Number(process.env.ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC ?? 25);
  return Number.isFinite(n) && n >= 0 ? n : 25;
}

export default function PromotionsPage() {
  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 text-ink">
    <header>
      <p className="text-xs uppercase tracking-wider text-ink">Operator</p>
      <h1 className="mt-2 text-3xl font-semibold">Promote venue markets to Arc</h1>
      <p className="mt-2 max-w-2xl text-sm text-ink-2">Markets from Polymarket, Kalshi and Manifold wait here for review. When the same question is priced differently on two venues, it is listed first. Nothing goes on chain until you approve it; the promotion job then re-checks the venue and creates the market on Arc.</p>
      <p className="mt-2 max-w-2xl rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">Approving a market spends {seedUsdc()} USDC of seed liquidity when the promotion job runs.</p>
    </header>
    <PromotionReview />
  </main>;
}
