'use client';

import dynamic from 'next/dynamic';

const loadWalletModal = () => import('./WalletModal');

/** Starts downloading the wallet modal early, for example when the pointer reaches a connect button. */
export const preloadWalletModal = () => { void loadWalletModal().catch(() => {}); };

const WalletModalImpl = dynamic(loadWalletModal);

/**
 * The connect-wallet modal, downloaded the first time it opens instead of with every page. It renders nothing while
 * closed, so mounting it only when open looks the same. Open it inside `startTransition` so the page stays on screen
 * while the code loads (the header sits above every loading boundary).
 */
export default function LazyWalletModal({ isOpen, onClose }: Readonly<{ isOpen: boolean; onClose: () => void }>) {
  return isOpen ? <WalletModalImpl isOpen onClose={onClose} /> : null;
}
