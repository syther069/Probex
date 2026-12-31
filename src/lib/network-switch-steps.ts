/**
 * The network switch (mainnet plan 5.2): four real steps, not a timer. A failed refresh or a wallet that refuses to
 * change chain never leaves the loading screen stuck; the wallet notice (NetworkSwitcher) handles a wallet on the
 * wrong chain afterwards.
 */
import { getNetwork, type NetworkId } from './networks';
import { withNetwork } from './network-selection';

/**
 * Where the switch navigates: the current page with `?network=<target>`, or the list from the page of one market, which the
 * other network does not have. Reusing the current URL as is would resend a
 * stale `?network=`, and the proxy would set the cookie back to the old network.
 */
export function switchUrl(loc: { pathname: string; search: string; hash: string }, target: NetworkId): string {
  if (loc.pathname.startsWith('/market/')) return withNetwork('/markets', target);
  return withNetwork(`${loc.pathname}${loc.search}${loc.hash}`, target);
}

export type SwitchStep = { index: 0 | 1 | 2 | 3; label: string };

export function switchStepLabels(target: NetworkId): [string, string, string, string] {
  return [
    target === 'mainnet' ? 'Switching to Arc mainnet' : 'Switching to Arc Testnet',
    'Loading markets',
    'Checking your wallet',
    'Ready',
  ];
}

export type SwitchDeps = {
  setNetwork: (id: NetworkId) => void;
  /** Re-renders server data for the new network; resolves when done. */
  refresh: () => Promise<void>;
  walletConnected: boolean;
  switchWalletChain: (chainId: number) => Promise<void>;
};

export async function runNetworkSwitch(
  target: NetworkId,
  deps: SwitchDeps,
  onStep: (step: SwitchStep) => void,
): Promise<{ walletSwitched: boolean }> {
  const labels = switchStepLabels(target);
  const step = (index: SwitchStep['index']) => onStep({ index, label: labels[index] });

  step(0);
  deps.setNetwork(target);

  step(1);
  try { await deps.refresh(); } catch { /* the page still shows the new network; data loads on the next request */ }

  step(2);
  let walletSwitched = false;
  if (deps.walletConnected) {
    try {
      await deps.switchWalletChain(getNetwork(target).chainId);
      walletSwitched = true;
    } catch { /* refused or unsupported: NetworkSwitcher shows "Switch wallet" */ }
  }

  step(3);
  return { walletSwitched };
}
