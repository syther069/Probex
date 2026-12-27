'use client';

import { createContext, useCallback, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useAccount, useSwitchChain } from 'wagmi';
import { getNetwork, pagesOpen, type NetworkId } from '@/lib/networks';
import { runNetworkSwitch, switchUrl, type SwitchStep } from '@/lib/network-switch-steps';
import { useNetwork } from './NetworkProvider';
import { SwitchingOverlayView } from './SwitchingOverlay';

const SwitchContext = createContext<(id: NetworkId) => void>(() => {});

/** Starts a network switch with the loading screen. A no-op outside NetworkSwitchHost. */
export function useNetworkSwitch(): (id: NetworkId) => void {
  return useContext(SwitchContext);
}

const REFRESH_TIMEOUT_MS = 8_000;
const SAFETY_CLOSE_MS = 15_000;
const READY_PAUSE_MS = 400;

/**
 * Owns the switch and its loading screen. Mounted inside the wallet providers (wagmi) and the app router. The wallet
 * is asked to change chain only for a network whose pages are open: nothing can be signed on mainnet during prelaunch.
 */
export function NetworkSwitchHost({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { network, setNetwork } = useNetwork();
  const { isConnected } = useAccount();
  const { switchChainAsync } = useSwitchChain();
  const [step, setStep] = useState<SwitchStep | null>(null);
  const [isPending, startTransition] = useTransition();
  const refreshDone = useRef<(() => void) | null>(null);
  const running = useRef(false);

  useEffect(() => {
    if (!isPending && refreshDone.current) {
      refreshDone.current();
      refreshDone.current = null;
    }
  }, [isPending]);

  /** Re-renders server data for the target network (see switchUrl). */
  const reload = useCallback((target: NetworkId) => new Promise<void>((resolve) => {
    const timer = setTimeout(() => { refreshDone.current = null; resolve(); }, REFRESH_TIMEOUT_MS);
    refreshDone.current = () => { clearTimeout(timer); resolve(); };
    startTransition(() => router.replace(switchUrl(window.location, target), { scroll: false }));
  }), [router]);

  const switchTo = useCallback((target: NetworkId) => {
    if (running.current || target === network) return;
    running.current = true;
    const safety = setTimeout(() => { running.current = false; setStep(null); }, SAFETY_CLOSE_MS);
    void runNetworkSwitch(target, {
      setNetwork,
      refresh: () => reload(target),
      walletConnected: isConnected && pagesOpen(getNetwork(target)),
      switchWalletChain: async (chainId) => { await switchChainAsync({ chainId }); },
    }, setStep).finally(() => {
      setTimeout(() => {
        clearTimeout(safety);
        running.current = false;
        setStep(null);
      }, READY_PAUSE_MS);
    });
  }, [isConnected, network, reload, setNetwork, switchChainAsync]);

  return (
    <SwitchContext.Provider value={switchTo}>
      {children}
      {step && <SwitchingOverlayView step={step} />}
    </SwitchContext.Provider>
  );
}
