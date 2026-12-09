'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import Link from 'next/link';
import {
  useAccount,
  useReadContract,
  useWriteContract,
  usePublicClient,
  useSignMessage,
} from 'wagmi';
import { decodeEventLog, type Address } from 'viem';
import { Check, Copy, Pencil, Wallet } from 'lucide-react';
import Button from '@/components/ui/Button';
import Chip from '@/components/ui/Chip';
import Dialog from '@/components/ui/Dialog';
import EmptyState from '@/components/ui/EmptyState';
import Identicon from '@/components/ui/Identicon';
import Input, { fieldClasses } from '@/components/ui/Input';
import Skeleton from '@/components/ui/Skeleton';
import { StatCard } from '@/components/ui/StatCard';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import ThemeToggle from '@/components/ui/ThemeToggle';
import { cx } from '@/components/ui/cx';
import { formatUsd, formatUsdc } from '@/components/ui/format';
import { activeArcNetworkId } from '@/lib/arc-network';
import PageContainer from '@/components/layout/PageContainer';
import ConnectWalletButton from '@/components/wallet/ConnectWalletButton';
import { arcChain, ARCSIGNAL_ABI, ARCSIGNAL_ADDRESS } from '@/lib/contracts';
import { Stake as BaseStake } from '@/types';
import toast from 'react-hot-toast';
import { profileUploadMessage, sha256Hex } from '@/lib/profile-upload-auth';

interface Stake extends BaseStake {
  isWin?: boolean;
  question?: string;
  /** The token this stake backs, from the market's follow token. */
  token?: 'YES' | 'NO';
}

const testnet = activeArcNetworkId === 'testnet';

function fmt(address?: string) {
  if (!address) return '—';
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

// ─── Component ────────────────────────────────────────────────────────────────

interface ProfileClientProps {
  walletAddress?: string;
  isPublic?: boolean;
}

export default function ProfileClient({ walletAddress, isPublic = false }: ProfileClientProps) {
  const { address: connectedAddress, chainId } = useAccount();
  const publicClient = usePublicClient({ chainId: arcChain.id });
  
  // The address we are viewing
  const targetAddress = (isPublic ? walletAddress : connectedAddress) as Address | undefined;
  
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);

  // ─── Profile Data from Contract ─────────────────────────────────────────────
  const { data: profileData, refetch: refetchProfile } = useReadContract({
    address: ARCSIGNAL_ADDRESS,
    abi: ARCSIGNAL_ABI,
    functionName: 'getProfile',
    args: targetAddress ? [targetAddress] : undefined,
    chainId: arcChain.id,
    query: { enabled: !!targetAddress },
  });

  const [localProfile, setLocalProfile] = useState<{username: string, bio: string, avatarUrl: string} | null>(null);

  let chainUsername = '';
  let chainBio = '';
  let chainAvatarUrl = '';

  if (profileData) {
    if (Array.isArray(profileData)) {
      chainUsername = profileData[0] || '';
      chainBio = profileData[1] || '';
      chainAvatarUrl = profileData[2] || '';
    } else if (typeof profileData === 'object') {
      const p = profileData as { username?: string; bio?: string; avatarUrl?: string };
      chainUsername = p.username || '';
      chainBio = p.bio || '';
      chainAvatarUrl = p.avatarUrl || '';
    }
  }

  const username = localProfile?.username ?? chainUsername;
  const bio = localProfile?.bio ?? chainBio;
  const avatarUrl = localProfile?.avatarUrl ?? chainAvatarUrl;

  // ─── Position Data from Contract ────────────────────────────────────────────
  const [stakes, setStakes] = useState<Stake[]>([]);
  const [loadingPositions, setLoadingPositions] = useState(true);
  const positionsRequest = useRef<Promise<void> | null>(null);

  const loadPositions = React.useCallback(async () => {
    if (!targetAddress) { setStakes([]); setLoadingPositions(false); return; }
    if (positionsRequest.current) return positionsRequest.current;
    const request = (async () => {
      setLoadingPositions(true);
      try {
        const response = await fetch(`/api/portfolio?address=${encodeURIComponent(targetAddress)}`, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Portfolio request failed (${response.status})`);
        const data = await response.json();
        const nextStakes: Stake[] = (data.positions ?? []).map((position: any, index: number) => ({
          id: `${position.marketId}-${position.side}-${index}`,
          walletAddress: targetAddress,
          txHash: '',
          createdAt: new Date().toISOString(),
          marketId: position.marketId,
          side: Number(position.side),
          amountUsdc: Number(position.stakeUsdc ?? 0),
          timestamp: new Date().toISOString(),
          pnl: position.isResolved ? Number(position.netPnl ?? 0) : undefined,
          isWin: position.isResolved ? Boolean(position.userWon) : undefined,
          question: position.market?.question,
          token: Number(position.side) === 0 ? (position.market?.followToken ?? 'YES') : position.market?.followToken === 'NO' ? 'YES' : 'NO',
        } as Stake));
        setStakes(nextStakes);
      } catch (err) { console.error('Failed to load portfolio positions:', err); }
      finally { setLoadingPositions(false); }
    })();
    positionsRequest.current = request;
    try { await request; } finally { positionsRequest.current = null; }
  }, [targetAddress]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      if (document.visibilityState === 'visible') await loadPositions();
      if (!cancelled) timer = setTimeout(() => void poll(), 60_000);
    };

    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void loadPositions();
    };

    void poll();
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [loadPositions]);

  // ─── Stats Derivation ───────────────────────────────────────────────────────
  const stats = useMemo(() => {
    let totalStaked = 0;
    let netProfit = 0;
    let wins = 0;
    let resolvedCount = 0;

    stakes.forEach(s => {
      totalStaked += s.amountUsdc;
      if (s.pnl !== undefined) {
        resolvedCount++;
        netProfit += s.pnl;
        if (s.isWin) wins++;
      }
    });

    return {
      totalStaked,
      netProfit,
      winRate: resolvedCount > 0 ? (wins / resolvedCount) * 100 : 0,
      marketsEntered: stakes.length,
    };
  }, [stakes]);

  // ─── UI State ───────────────────────────────────────────────────────────────
  const [copied, setCopied] = useState(false);
  const copyAddress = () => {
    if (targetAddress) {
      navigator.clipboard.writeText(targetAddress);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  
  // ─── Edit Modal ─────────────────────────────────────────────────────────────
  const [isEditing, setIsEditing] = useState(false);
  const [editForm, setEditForm] = useState({ username: '', bio: '', avatarUrl: '' });
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [isConfirmingProfile, setIsConfirmingProfile] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const { writeContractAsync, isPending: isSaving } = useWriteContract();
  const { signMessageAsync } = useSignMessage();

  const handleEditClick = () => {
    setEditForm({ username, bio, avatarUrl });
    setAvatarPreview(avatarUrl || null);
    setIsEditing(true);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      toast.error('Choose a JPEG, PNG, or WebP image');
      e.target.value = '';
      return;
    }

    if (file.size > 2 * 1024 * 1024) {
      toast.error('Profile images must be 2 MB or smaller');
      e.target.value = '';
      return;
    }

    // Show local preview immediately
    const localUrl = URL.createObjectURL(file);
    setAvatarPreview(localUrl);

    // Upload via server proxy endpoint
    setIsUploading(true);
    try {
      if (!connectedAddress) throw new Error('Connect the wallet that owns this profile before uploading.');
      const timestamp = Date.now().toString();
      const fileHash = await sha256Hex(await file.arrayBuffer());
      const signature = await signMessageAsync({
        message: profileUploadMessage(connectedAddress, timestamp, fileHash),
      });
      const formData = new FormData();
      formData.append('image', file);
      const res = await fetch('/api/profile/upload', {
        method: 'POST',
        headers: {
          'x-wallet-address': connectedAddress,
          'x-upload-timestamp': timestamp,
          'x-upload-signature': signature,
        },
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || !json.success || !json.url) {
        throw new Error(json.error || 'Profile image upload failed');
      }

      setEditForm(f => ({ ...f, avatarUrl: json.url }));
      setAvatarPreview(json.url);
    } catch (err) {
      URL.revokeObjectURL(localUrl);
      setAvatarPreview(editForm.avatarUrl || null);
      toast.error(err instanceof Error ? err.message : 'Profile image upload failed');
    } finally {
      setIsUploading(false);
      e.target.value = '';
    }
  };


  const handleSave = async () => {
    if (!targetAddress) return;
    if (!publicClient) {
      toast.error('ARC RPC is unavailable. Please try again.');
      return;
    }
    if (chainId !== arcChain.id) {
      toast.error(`Switch to ${arcChain.name} (${arcChain.id}) before updating your profile.`);
      return;
    }

    const newUsername = editForm.username.trim().toLowerCase();
    if (newUsername.length > 0) {
      if (!/^[a-z0-9_]+$/.test(newUsername)) {
        toast.error('Username can only contain lowercase letters, numbers, and underscores');
        return;
      }
      if (newUsername.length < 3 || newUsername.length > 20) {
        toast.error('Username must be between 3 and 20 characters');
        return;
      }

      // Pre-flight check if username is taken
      try {
        if (publicClient && newUsername !== username) {
          const owner = await publicClient.readContract({
            address: ARCSIGNAL_ADDRESS,
            abi: ARCSIGNAL_ABI,
            functionName: 'getAddressByUsername',
            args: [newUsername]
          }) as string;
          
          if (owner && owner !== '0x0000000000000000000000000000000000000000' && owner.toLowerCase() !== targetAddress.toLowerCase()) {
            toast.error('Username is already taken by another operator');
            return;
          }
        }
      } catch (err) {
        console.error('Username availability check failed', err);
        toast.error('Could not verify username availability. Please retry.');
        return;
      }
    }
    if (new TextEncoder().encode(editForm.bio).length > 280) {
      toast.error('Bio must be 280 bytes or shorter');
      return;
    }
    if (new TextEncoder().encode(editForm.avatarUrl).length > 512) {
      toast.error('Avatar URL is too long');
      return;
    }

    try {
      setIsConfirmingProfile(true);
      const { request } = await publicClient.simulateContract({
        account: targetAddress as Address,
        address: ARCSIGNAL_ADDRESS,
        abi: ARCSIGNAL_ABI,
        functionName: 'setProfile',
        args: [newUsername, editForm.bio, editForm.avatarUrl],
      });
      const hash = await writeContractAsync(request);
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success' || receipt.to?.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) {
        throw new Error('Profile transaction was not finalized successfully on Probex.');
      }
      const hasMatchingProfileEvent = receipt.logs.some((log) => {
        if (log.address.toLowerCase() !== ARCSIGNAL_ADDRESS.toLowerCase()) return false;
        try {
          const decoded = decodeEventLog({ abi: ARCSIGNAL_ABI, data: log.data, topics: log.topics });
          if (decoded.eventName !== 'ProfileUpdated') return false;
          const args = decoded.args as {
            user: string;
            username: string;
            bio: string;
            avatarUrl: string;
          };
          return args.user.toLowerCase() === targetAddress.toLowerCase()
            && args.username === newUsername
            && args.bio === editForm.bio
            && args.avatarUrl === editForm.avatarUrl;
        } catch {
          return false;
        }
      });
      if (!hasMatchingProfileEvent) {
        throw new Error('The finalized transaction did not contain the expected Probex profile event.');
      }

      toast.success('Profile finalized on Arc.');
      setIsEditing(false);
      setLocalProfile({ username: newUsername, bio: editForm.bio, avatarUrl: editForm.avatarUrl });
    } catch (e: any) {
      console.error('Failed to save profile', e);
      toast.error('Update failed: ' + (e?.shortMessage || e?.message || 'Unknown error'));
    } finally {
      setIsConfirmingProfile(false);
    }
  };

  if (!mounted) return null;

  if (!targetAddress) {
    return (
      <PageContainer className="pt-8 pb-24 md:pb-16">
        <h1 className="mb-6 text-[28px] font-semibold tracking-tight text-ink sm:text-[32px]">Profile</h1>
        <EmptyState
          icon={<Wallet aria-hidden className="h-6 w-6" />}
          title="Sign in to see your profile"
          body="Your name, bio and trading record live here."
          action={<ConnectWalletButton />}
        />
      </PageContainer>
    );
  }

  const fmtUsdc = (n: number) => formatUsdc(n, { test: testnet });
  const resolvedCount = stakes.filter((s) => s.pnl !== undefined).length;

  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-1 items-start gap-4">
          {avatarUrl ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img src={avatarUrl} alt="" className="h-16 w-16 shrink-0 rounded-full border border-rule object-cover" />
          ) : (
            <Identicon address={targetAddress} className="h-16 w-16 shrink-0 border border-rule" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <h1 className="break-words text-[24px] font-semibold tracking-tight text-ink sm:text-[28px]">
              {username || fmt(targetAddress)}
            </h1>
            <div className="flex items-center gap-1.5 text-sm text-ink-2">
              <span className="font-mono">{fmt(targetAddress)}</span>
              <button
                type="button"
                onClick={copyAddress}
                aria-label="Copy wallet address"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-3 transition-colors hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
              >
                {copied ? <Check aria-hidden size={14} className="text-success" /> : <Copy aria-hidden size={14} />}
              </button>
            </div>
            {bio && <p className="max-w-reading break-words pt-1 text-sm text-ink-2">{bio}</p>}
          </div>
        </div>
        {!isPublic && (
          <Button variant="secondary" icon={<Pencil aria-hidden className="h-4 w-4" />} onClick={handleEditClick} className="self-start">
            Edit profile
          </Button>
        )}
      </header>

      <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {loadingPositions ? (
          <><Skeleton className="h-[76px]" /><Skeleton className="h-[76px]" /><Skeleton className="h-[76px]" /><Skeleton className="h-[76px]" /></>
        ) : (
          <>
            <StatCard label="Markets traded" value={String(new Set(stakes.map((s) => s.marketId)).size)} hint="Pool markets this address has staked in." />
            <StatCard label="Staked" value={fmtUsdc(stats.totalStaked)} hint="Total staked across those markets, settled or not." />
            <StatCard
              label="Net profit and loss"
              value={resolvedCount ? `${stats.netProfit > 0 ? '+' : ''}${fmtUsdc(stats.netProfit)}` : '—'}
              tone={!resolvedCount || stats.netProfit === 0 ? 'neutral' : stats.netProfit > 0 ? 'success' : 'danger'}
              hint="Winnings minus lost stakes on settled markets."
            />
            <StatCard label="Win rate" value={resolvedCount ? `${stats.winRate.toFixed(1)}%` : '—'} hint="Share of settled positions that won." />
          </>
        )}
      </div>

      <section aria-labelledby="profile-positions-heading" className="mt-10 space-y-3">
        <h2 id="profile-positions-heading" className="text-lg font-semibold text-ink">Positions</h2>
        {loadingPositions ? (
          <div className="space-y-2" aria-hidden><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>
        ) : stakes.length === 0 ? (
          <EmptyState
            title="No positions yet"
            body={isPublic ? 'This address has not staked in any pool markets.' : 'Positions you take appear here.'}
            action={<Button variant="secondary" href="/markets">Browse markets</Button>}
          />
        ) : (
          <div className="rounded-xl border border-rule bg-panel">
            <Table>
              <thead className="border-b border-rule">
                <tr><Th>Market</Th><Th>Side</Th><Th numeric>Stake</Th><Th numeric className="hidden sm:table-cell">Result</Th></tr>
              </thead>
              <tbody>
                {stakes.map((stake) => (
                  <Tr key={stake.id}>
                    <Td className="min-w-[150px] max-w-[460px] sm:min-w-[200px]">
                      <Link href={`/market/${stake.marketId}`} className="line-clamp-2 break-words font-medium text-ink hover:underline">
                        {stake.question || `Market ${stake.marketId.slice(0, 8)}`}
                      </Link>
                    </Td>
                    <Td><Chip tone={stake.token === 'NO' ? 'no' : 'yes'}>{stake.token ?? 'YES'}</Chip></Td>
                    <Td numeric>
                      {formatUsd(stake.amountUsdc)}
                      <span className={cx('block text-xs sm:hidden', stake.pnl === undefined ? 'font-sans text-ink-3' : stake.pnl > 0 ? 'text-success' : stake.pnl < 0 ? 'text-danger' : 'text-ink-2')}>
                        {stake.pnl === undefined ? 'Open' : `${stake.pnl > 0 ? '+' : stake.pnl < 0 ? '−' : ''}${formatUsd(Math.abs(stake.pnl))}`}
                      </span>
                    </Td>
                    <Td numeric className={cx('hidden sm:table-cell', stake.pnl !== undefined && stake.pnl > 0 && 'text-success', stake.pnl !== undefined && stake.pnl < 0 && 'text-danger')}>
                      {stake.pnl === undefined ? <span className="font-sans text-ink-3">Open</span> : `${stake.pnl > 0 ? '+' : stake.pnl < 0 ? '−' : ''}${formatUsd(Math.abs(stake.pnl))}`}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </section>

      {!isPublic && (
        <section aria-labelledby="profile-settings-heading" className="mt-10 space-y-3">
          <h2 id="profile-settings-heading" className="text-lg font-semibold text-ink">Settings</h2>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rule bg-panel p-4">
            <div>
              <p className="text-sm font-medium text-ink">Theme</p>
              <p className="text-sm text-ink-2">Light, dark, or follow your device.</p>
            </div>
            <ThemeToggle />
          </div>
        </section>
      )}

      <Dialog
        open={isEditing}
        onClose={() => { if (!isUploading && !isSaving && !isConfirmingProfile) setIsEditing(false); }}
        title="Edit profile"
        description="Your name, bio and photo are saved on Arc and anyone can see them."
        footer={
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setIsEditing(false)} disabled={isSaving || isConfirmingProfile}>Cancel</Button>
            <Button onClick={handleSave} disabled={isUploading || isSaving || isConfirmingProfile} loading={isSaving || isConfirmingProfile}>
              {isUploading ? 'Uploading…' : isConfirmingProfile ? 'Saving on Arc…' : isSaving ? 'Confirm in wallet…' : 'Save profile'}
            </Button>
          </div>
        }
      >
        <div className="space-y-5">
          <div className="flex items-center gap-4">
            {avatarPreview ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={avatarPreview} alt="Photo preview" className="h-16 w-16 shrink-0 rounded-full border border-rule object-cover" />
            ) : (
              <Identicon address={targetAddress} className="h-16 w-16 shrink-0 border border-rule" />
            )}
            <div className="space-y-1">
              <Button variant="secondary" size="sm" onClick={() => fileInputRef.current?.click()} disabled={isUploading} loading={isUploading}>
                {isUploading ? 'Uploading…' : 'Upload photo'}
              </Button>
              <p className="text-xs text-ink-3">JPG, PNG or WebP, up to 2 MB.</p>
            </div>
            <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={handleFileChange} />
          </div>
          <Input
            label="Username"
            value={editForm.username}
            onChange={(e) => setEditForm({ ...editForm, username: e.target.value })}
            autoComplete="off"
            spellCheck={false}
          />
          <div className="space-y-1.5">
            <label htmlFor="profile-bio" className="block text-sm font-medium text-ink">Bio</label>
            <textarea
              id="profile-bio"
              value={editForm.bio}
              onChange={(e) => setEditForm({ ...editForm, bio: e.target.value })}
              rows={4}
              className={cx(fieldClasses, 'h-auto resize-none py-2.5')}
            />
            <p className="text-xs text-ink-3">Up to 280 characters.</p>
          </div>
        </div>
      </Dialog>
    </PageContainer>
  );
}
