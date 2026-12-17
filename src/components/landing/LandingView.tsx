import Footer from '@/components/layout/Footer';
import PageContainer from '@/components/layout/PageContainer';
import type { SerializableMarket } from '@/lib/markets';
import AccountsSection from './AccountsSection';
import AiVsPrice from './AiVsPrice';
import Faq from './Faq';
import Hero from './Hero';
import HowItWorks from './HowItWorks';
import LiveMarketsStrip from './LiveMarketsStrip';
import Settlement from './Settlement';
import { pickLandingMarkets } from './marketSummary';
import s from './landing.module.css';

export default function LandingView({ markets }: { markets: SerializableMarket[] }) {
  const picked = pickLandingMarkets(markets, 6);
  return (
    <>
      <PageContainer width="full" padded={false} className={s.landing}>
        <Hero markets={picked} />
        <LiveMarketsStrip markets={picked} />
        <HowItWorks />
        <AiVsPrice market={picked[0]} />
        <Settlement market={picked[0]} />
        <Faq />
        <AccountsSection />
      </PageContainer>
      <Footer showTheme />
    </>
  );
}
