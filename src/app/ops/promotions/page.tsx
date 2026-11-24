import PromotionReview from './PromotionReview';

export const metadata = { title: 'Market promotions | ArcSignal ops', robots: { index: false, follow: false } };

export const dynamic = 'force-dynamic';

/** The seed liquidity promote-live-markets uses (ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC, default 25). */
function seedUsdc() {
  const n = Number(process.env.ARCSIGNAL_V2_EXTERNAL_INITIAL_LIQUIDITY_USDC ?? 25);
  return Number.isFinite(n) && n >= 0 ? n : 25;
}

export default function PromotionsPage() {
  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 text-[#f1eef4]">
    <header>
      <p className="text-xs uppercase tracking-wider text-[#ddb7ff]">Operator</p>
      <h1 className="mt-2 text-3xl font-semibold">Promote venue markets to Arc</h1>
      <p className="mt-2 max-w-2xl text-sm text-[#b0abb5]">Markets from Polymarket, Kalshi and Manifold wait here for review. When the same question is priced differently on two venues, it is listed first. Nothing goes on chain until you approve it; the promotion job then re-checks the venue and creates the market on Arc.</p>
      <p className="mt-2 max-w-2xl rounded-lg border border-[#f2c66d]/30 bg-[#f2c66d]/10 px-3 py-2 text-sm text-[#f2c66d]">Approving a market spends {seedUsdc()} USDC of seed liquidity when the promotion job runs.</p>
    </header>
    <PromotionReview />
  </main>;
}
