import { Geist } from 'next/font/google';
import styles from './TradingDesign.module.css';

const geist = Geist({ subsets: ['latin'], variable: '--font-trading-body', display: 'swap' });

// Applied only by the seven trading surfaces; other pages retain their theme. Removed in redesign Task 15.
export const tradingDesign = `${geist.variable} ${styles.scope}`;

export { useMotionOk as useTradingMotion, useDialogFocus as useTradingDialog } from '@/components/ui/useDialog';
