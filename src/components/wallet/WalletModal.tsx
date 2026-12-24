'use client';

import { useDialogFocus } from '@/components/ui/useDialog';

import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Loader2, ShieldCheck, Wallet, X, ChevronRight, AlertCircle } from 'lucide-react';
import { useWallet } from '@/hooks/useWallet';
import type { Connector } from 'wagmi';

interface WalletModalProps {
  isOpen: boolean;
  onClose: () => void;
}

import { WalletIcon, type WalletBrand } from './WalletIcons';

interface WalletOption {
  key: string;
  brand: WalletBrand;
  label: string;
  description: string;
  iconUrl?: string;
  connector?: Connector;
  href?: string;
}

const LAST_WALLET_KEY = 'arcsignal:last-wallet';

const INSTALL_OPTIONS: WalletOption[] = [
  {
    key: 'phantom-install',
    brand: 'phantom',
    label: 'Phantom',
    description: 'Solana & EVM wallet',
    href: 'https://phantom.app/download',
  },
  {
    key: 'trust-install',
    brand: 'trust',
    label: 'Trust Wallet',
    description: 'Multi-chain mobile & web',
    href: 'https://trustwallet.com/browser-extension',
  },
];

function safeGetStorage(key: string): string | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(key);
    }
  } catch {
    // Ignore localStorage errors in private / sandboxed mode
  }
  return null;
}

function safeSetStorage(key: string, value: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value);
    }
  } catch {
    // Ignore
  }
}

function getWalletBrand(connector?: Connector | null): WalletBrand {
  if (!connector) return 'generic';
  const id = String(connector.id || '').toLowerCase();
  const name = String(connector.name || '').toLowerCase();

  if (id.includes('walletconnect') || name.includes('walletconnect')) return 'walletconnect';
  if (id.includes('rabby') || name.includes('rabby')) return 'rabby';
  if (id.includes('metamask') || name.includes('metamask') || id === 'injected') return 'metamask';
  if (id.includes('coinbase') || name.includes('coinbase')) return 'coinbase';
  if (id.includes('okx') || id.includes('okex') || name.includes('okx')) return 'okx';
  if (id.includes('phantom') || name.includes('phantom')) return 'phantom';
  if (id.includes('trust') || name.includes('trust')) return 'trust';
  return 'generic';
}

function getConnectorLabel(connector?: Connector | null): string {
  if (!connector) return 'Unknown Wallet';
  const brand = getWalletBrand(connector);
  if (brand === 'rabby') return 'Rabby Wallet';
  if (brand === 'metamask') return 'MetaMask';
  if (brand === 'coinbase') return 'Coinbase Wallet';
  if (brand === 'okx') return 'OKX Wallet';
  if (brand === 'phantom') return 'Phantom';
  if (brand === 'trust') return 'Trust Wallet';
  if (brand === 'walletconnect') return 'Phone wallet (WalletConnect)';
  return String(connector.name || 'Browser Wallet');
}

function getDescription(brand: WalletBrand, isRecent: boolean, isDetected: boolean) {
  if (isRecent) return 'Recent';
  if (brand === 'walletconnect') return 'Scan a QR code with any mobile wallet';
  if (isDetected) return 'Detected';
  return 'Available';
}

function brandRank(brand: WalletBrand): number {
  switch (brand) {
    case 'rabby': return 1;
    case 'metamask': return 2;
    case 'okx': return 3;
    case 'coinbase': return 4;
    case 'phantom': return 5;
    case 'trust': return 6;
    case 'walletconnect': return 7;
    default: return 8;
  }
}

function getErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const lower = raw.toLowerCase();
  if (lower.includes('reject') || lower.includes('denied') || lower.includes('user cancel')) {
    return 'Connection rejected in wallet.';
  }
  if (lower.includes('timeout') || lower.includes('timed out')) {
    return "Wallet didn't respond. Please check your extension.";
  }
  if (lower.includes('not found') || lower.includes('provider')) {
    return 'Wallet extension not detected.';
  }
  return 'Connection failed. Please try again.';
}

export default function WalletModal({ isOpen, onClose }: WalletModalProps) {
  const dialogRef = useDialogFocus(isOpen);
  const { connect, connectors } = useWallet();
  const [pendingUid, setPendingUid] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastWalletUid, setLastWalletUid] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMessage(null);
    setLastWalletUid(safeGetStorage(LAST_WALLET_KEY));

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !pendingUid) {
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose, pendingUid]);

  useEffect(() => {
    if (!pendingUid) return;

    const timeout = window.setTimeout(() => {
      setErrorMessage("Wallet didn't respond in time. Please check your extension.");
      setPendingUid(null);
    }, 15000);

    return () => window.clearTimeout(timeout);
  }, [pendingUid]);

  const walletOptions = useMemo(() => {
    try {
      const detected: WalletOption[] = (connectors || []).map((connector, index) => {
        const brand = getWalletBrand(connector);
        const label = getConnectorLabel(connector);
        const uid = connector?.uid || `connector-${index}`;
        const isRecent = !!(lastWalletUid && uid === lastWalletUid);
        return {
          key: uid,
          brand,
          label,
          description: getDescription(brand, isRecent, true),
          iconUrl: (connector as any)?.icon,
          connector,
        };
      });

      const detectedBrands = new Set(detected.map((opt) => opt.brand));
      const installOnly = INSTALL_OPTIONS.filter((opt) => !detectedBrands.has(opt.brand));

      return [...detected, ...installOnly].sort((a, b) => {
        const rankA = brandRank(a.brand);
        const rankB = brandRank(b.brand);
        if (rankA !== rankB) return rankA - rankB;
        return String(a.label || '').localeCompare(String(b.label || ''));
      });
    } catch {
      return [];
    }
  }, [connectors, lastWalletUid]);

  if (!isOpen) return null;

  const handleConnect = (option: WalletOption) => {
    if (!option.connector) {
      if (option.href && typeof window !== 'undefined') {
        window.open(option.href, '_blank', 'noopener,noreferrer');
      }
      return;
    }
    if (pendingUid) return;

    setErrorMessage(null);
    const uid = option.connector.uid || option.key;
    setPendingUid(uid);

    try {
      connect(
        { connector: option.connector },
        {
          onSuccess: () => {
            safeSetStorage(LAST_WALLET_KEY, uid);
            setPendingUid(null);
            onClose();
          },
          onError: (err) => {
            setPendingUid(null);
            setErrorMessage(getErrorMessage(err));
          },
        }
      );
    } catch (err) {
      setPendingUid(null);
      setErrorMessage(getErrorMessage(err));
    }
  };

  // Portaled to <body>: the top bar's backdrop blur would otherwise trap this fixed overlay inside the bar.
  return createPortal(
    <div
      className="fixed inset-0 z-[9999] flex items-center justify-center bg-ink/40 p-4 backdrop-blur-[2px] dark:bg-black/60 animate-in fade-in duration-[140ms]"
      onClick={() => {
        if (!pendingUid) onClose();
      }}
    >
      <div
        role="dialog"
        ref={dialogRef}
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby="wallet-modal-title"
        className="relative flex w-full max-w-[440px] max-h-[calc(100dvh-24px)] flex-col overflow-hidden rounded-2xl border border-rule bg-panel text-ink shadow-card"
        onClick={(event) => event.stopPropagation()}
      >

        {/* Modal Header */}
        <div className="flex items-center justify-between border-b border-rule bg-sunken px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-rule bg-sunken text-mark shrink-0">
              <Wallet size={17} strokeWidth={2} />
            </div>
            <div>
              <h2 id="wallet-modal-title" className="text-xl font-semibold tracking-tight text-ink leading-tight">
                Connect Wallet
              </h2>
              <span className="text-[13px] text-ink-2">
                Choose a wallet to continue
              </span>
            </div>
          </div>
          <button
            type="button"
            disabled={!!pendingUid}
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-11 w-11 items-center justify-center rounded-full border border-rule bg-sunken text-ink-2 transition-all hover:bg-rule/60 hover:text-ink disabled:opacity-50"
          >
            <X size={15} />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-5 flex flex-col gap-3 min-h-0 overflow-y-auto">
          {errorMessage && (
            <div role="alert" className="flex items-center gap-2 rounded-xl border border-danger/30 bg-danger/10 px-3 py-2.5 text-xs text-danger animate-in fade-in">
              <AlertCircle size={14} className="shrink-0 text-danger" />
              <span className="flex-1 leading-4">{errorMessage}</span>
            </div>
          )}

          <div className="flex flex-col gap-1.5 max-h-[min(400px,50dvh)] overflow-y-auto custom-scrollbar pr-0.5">
            {walletOptions.map((option) => {
              const isPending = pendingUid === option.key || (!!option.connector && pendingUid === option.connector.uid);
              const disabled = !!pendingUid && !isPending;
              const isRecent = !!(lastWalletUid && (lastWalletUid === option.key || lastWalletUid === option.connector?.uid));

              return (
                <button
                  key={option.key}
                  type="button"
                  disabled={disabled}
                  onClick={() => handleConnect(option)}
                  className="group flex w-full items-center justify-between rounded-xl border border-rule bg-panel px-4 py-4 text-left transition-all duration-[140ms] hover:border-mark/40 hover:bg-sunken hover:shadow-card active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <WalletIcon brand={option.brand} iconUrl={option.iconUrl} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-ink group-hover:text-mark transition-colors">
                          {option.label}
                        </span>
                        {isRecent && (
                          <span className="rounded-full bg-cta/20 border border-mark/30 px-1.5 py-0.2 font-mono text-[13px] font-bold uppercase text-mark">
                            Recent
                          </span>
                        )}
                      </div>
                      <span className="text-[13px] text-ink-2">{option.description}</span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {isPending ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-cta/15 border border-mark/30 px-2 py-0.5 text-xs font-semibold text-mark">
                        <Loader2 size={11} className="animate-spin" />
                        <span className="text-[13px]">Connecting</span>
                      </span>
                    ) : option.connector ? (
                      <ChevronRight size={15} className="text-ink-2 group-hover:text-ink group-hover:translate-x-0.5 transition-all" />
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-sunken border border-rule px-2 py-0.5 text-[13px] font-mono text-ink-2 group-hover:text-ink">
                        Install <ExternalLink size={10} />
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <p className="rounded-xl border border-rule bg-sunken px-3 py-2 text-[13px] leading-snug text-ink-2">
            <strong className="text-ink">New to wallets?</strong> A wallet is the app that holds your USDC and confirms each trade. Install one above, or connect a phone wallet by QR code.
          </p>

          {/* Security / Sign-in info badge */}
          <div className="mt-2 flex items-center gap-2.5 rounded-xl border border-success/20 bg-success/5 px-3 py-2 text-[13px] leading-tight text-ink">
            <ShieldCheck className="h-4 w-4 shrink-0 text-success" />
            <span>
              <strong className="text-success">Sign-in only.</strong> No transaction or network fee.
            </span>
          </div>

          {/* Footer Terms */}
          <div className="mt-1 text-center text-[13px] text-ink-2">
            By connecting, you agree to{' '}
            <a href="/terms" className="text-mark hover:underline">Terms</a>
            {' '}&{' '}
            <a href="/privacy" className="text-mark hover:underline">Privacy</a>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
