import Footer from '@/components/layout/Footer';
import PageContainer from '@/components/layout/PageContainer';
import type { SerializableMarket } from '@/lib/markets';
import AccountsSection from './AccountsSection';
import AiVsPrice from './AiVsPrice';
import Costs from './Costs';
import Facts from './Facts';
import Faq from './Faq';
import Hero from './Hero';
import HowItWorks from './HowItWorks';
import Settlement from './Settlement';
import Steps from './Steps';
import { pickLandingMarkets } from './marketSummary';
import s from './landing.module.css';

export default function LandingView({ markets }: { markets: SerializableMarket[] }) {
  const open = pickLandingMarkets(markets, Number.MAX_SAFE_INTEGER);
  const picked = open.slice(0, 6);
  return (
    <>
      <PageContainer width="full" padded={false} className={s.landing}>
        <Hero markets={picked} />
        <Facts openMarkets={open.length} />
        <HowItWorks />
        <Steps />
        <AiVsPrice market={picked[0]} />
        <Settlement market={picked[0]} />
        <Costs />
        <Faq />
        <AccountsSection />
      </PageContainer>
      <Footer showTheme />
    </>
  );
}
