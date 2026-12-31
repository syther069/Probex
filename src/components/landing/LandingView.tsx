import Footer from '@/components/layout/Footer';
import PageContainer from '@/components/layout/PageContainer';
import type { SerializableMarket } from '@/lib/markets';
import type { NetworkId } from '@/lib/networks';
import { landingNetwork } from './landingNetwork';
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

/** `markets` is null when they could not be read. */
export default function LandingView({ markets, network }: { markets: SerializableMarket[] | null; network: NetworkId }) {
  const net = landingNetwork(network);
  const open = pickLandingMarkets(markets ?? [], Number.MAX_SAFE_INTEGER);
  const picked = open.slice(0, 6);
  return (
    <>
      <PageContainer width="full" padded={false} className={s.landing}>
        <Hero markets={picked} net={net} />
        <Facts openMarkets={markets === null ? null : open.length} net={net} />
        <HowItWorks net={net} />
        <Steps net={net} />
        <AiVsPrice market={picked[0]} net={net} />
        <Settlement market={picked[0]} net={net} />
        <Costs net={net} />
        <Faq net={net} />
        <AccountsSection net={net} />
      </PageContainer>
      <Footer showTheme />
    </>
  );
}
