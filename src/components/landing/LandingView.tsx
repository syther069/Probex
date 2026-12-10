import Footer from '@/components/layout/Footer';
import PageContainer from '@/components/layout/PageContainer';
import type { SerializableMarket } from '@/lib/markets';
import AccountsSection from './AccountsSection';
import AiVsPrice from './AiVsPrice';
import Faq from './Faq';
import Hero from './Hero';
import HowItWorks from './HowItWorks';
import LiveMarketsStrip from './LiveMarketsStrip';
import { pickLandingMarkets } from './marketSummary';

export default function LandingView({ markets }: { markets: SerializableMarket[] }) {
  const picked = pickLandingMarkets(markets, 7);
  const [hero, ...rest] = picked;
  return (
    <>
      <PageContainer>
        <Hero market={hero ?? null} />
        <LiveMarketsStrip markets={rest.slice(0, 6)} />
        <HowItWorks />
        <AiVsPrice markets={picked} />
        <AccountsSection />
        <Faq />
      </PageContainer>
      <Footer />
    </>
  );
}
