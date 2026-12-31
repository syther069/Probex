import { describe, expect, it, vi } from 'vitest';
import { runNetworkSwitch, switchStepLabels, type SwitchStep } from '@/lib/network-switch-steps';

function deps(over: Partial<Parameters<typeof runNetworkSwitch>[1]> = {}) {
  const calls: string[] = [];
  return {
    calls,
    d: {
      setNetwork: vi.fn((id: string) => { calls.push(`set:${id}`); }),
      refresh: vi.fn(async () => { calls.push('refresh'); }),
      walletConnected: true,
      switchWalletChain: vi.fn(async (chainId: number) => { calls.push(`wallet:${chainId}`); }),
      ...over,
    },
  };
}

describe('network switch steps', () => {
  it('labels the four steps', () => {
    expect(switchStepLabels('mainnet')).toEqual(['Switching to Arc mainnet', 'Loading markets', 'Checking your wallet', 'Ready']);
    expect(switchStepLabels('testnet')[0]).toBe('Switching to Arc Testnet');
  });

  it('runs the steps in order and awaits the refresh before the wallet step', async () => {
    const { calls, d } = deps();
    const steps: SwitchStep[] = [];
    const result = await runNetworkSwitch('mainnet', d, (s) => { steps.push(s); calls.push(`step:${s.index}`); });
    expect(steps.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(calls).toEqual(['step:0', 'set:mainnet', 'step:1', 'refresh', 'step:2', 'wallet:5042', 'step:3']);
    expect(result).toEqual({ walletSwitched: true });
  });

  it('skips the wallet when none is connected', async () => {
    const { d } = deps({ walletConnected: false });
    const result = await runNetworkSwitch('testnet', d, () => {});
    expect(d.switchWalletChain).not.toHaveBeenCalled();
    expect(result).toEqual({ walletSwitched: false });
  });

  it('finishes when the wallet refuses to switch', async () => {
    const { d } = deps({ switchWalletChain: vi.fn(async () => { throw new Error('User rejected'); }) });
    const steps: number[] = [];
    const result = await runNetworkSwitch('mainnet', d, (s) => steps.push(s.index));
    expect(steps).toEqual([0, 1, 2, 3]);
    expect(result).toEqual({ walletSwitched: false });
  });

  it('finishes when the refresh fails', async () => {
    const { d } = deps({ refresh: vi.fn(async () => { throw new Error('offline'); }) });
    const steps: number[] = [];
    await runNetworkSwitch('mainnet', d, (s) => steps.push(s.index));
    expect(steps).toEqual([0, 1, 2, 3]);
  });
});

describe('switchUrl', () => {
  it('replaces a stale ?network= so the proxy does not set the old network back', async () => {
    const { switchUrl } = await import('@/lib/network-switch-steps');
    expect(switchUrl({ pathname: '/markets', search: '?network=testnet', hash: '' }, 'mainnet')).toBe('/markets?network=mainnet');
    expect(switchUrl({ pathname: '/analytics', search: '?tab=chart', hash: '#money' }, 'testnet')).toBe('/analytics?tab=chart&network=testnet#money');
  });

  it('leaves a market for the list: the market is not on the other network', async () => {
    const { switchUrl } = await import('@/lib/network-switch-steps');
    expect(switchUrl({ pathname: '/market/7', search: '?tab=chart', hash: '#trade' }, 'testnet')).toBe('/markets?network=testnet');
  });
});
