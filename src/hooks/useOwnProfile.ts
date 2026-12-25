'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OwnProfileAnswer } from '@/app/api/profile/route';
import type { OwnProfile, ProfileDraft, ProfileErrors, Visibility } from '@/lib/profile-rules';

/** `off`: the server has no sign-in set up, so profiles cannot be edited. */
export type OwnProfileState = { status: 'signed-out' } | { status: 'off' } | ({ status: 'signed-in' } & OwnProfileAnswer);

const keyOf = (address: string | undefined) => ['own-profile', address?.toLowerCase()];

async function fetchOwnProfile(address: string): Promise<OwnProfileState> {
  const response = await fetch(`/api/profile?address=${address}`, { cache: 'no-store' });
  if (response.status === 401) return { status: 'signed-out' };
  if (response.status === 503) return { status: 'off' };
  if (!response.ok) throw new Error('Your profile could not be loaded.');
  return { status: 'signed-in', ...await response.json() as OwnProfileAnswer };
}

export class ProfileSaveError extends Error {
  constructor(message: string, readonly errors: ProfileErrors, readonly signedOut: boolean) { super(message); }
}

async function send(method: 'PUT' | 'PATCH', body: object): Promise<OwnProfile> {
  const response = await fetch('/api/profile', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const answer = await response?.json().catch(() => null) as { profile?: OwnProfile; error?: string; errors?: ProfileErrors } | null | undefined;
  if (!response?.ok || !answer?.profile) {
    throw new ProfileSaveError(answer?.error ?? 'This could not be saved. Check your connection and try again.', answer?.errors ?? {}, response?.status === 401);
  }
  return answer.profile;
}

/**
 * The signed-in wallet's own profile. Every request names the wallet it is for, and the answer is kept under that wallet, so a
 * switch in the middle of a save never mixes two profiles. Read once: nobody else can change it.
 */
export function useOwnProfile(address: string | undefined) {
  const client = useQueryClient();
  const queryKey = keyOf(address);
  const query = useQuery({ queryKey, queryFn: () => fetchOwnProfile(address!), enabled: !!address, staleTime: 60_000, gcTime: 0, refetchOnWindowFocus: false, retry: 1 });
  const onSuccess = (profile: OwnProfile) => {
    const saved: OwnProfileState = { status: 'signed-in', profile, old: null, canSave: true };
    client.setQueryData(queryKey, saved);
  };

  const save = useMutation({
    mutationFn: ({ profile, visibility }: { profile: ProfileDraft; visibility?: Visibility }) => send('PUT', { address, profile, visibility }), onSuccess,
  });
  // One after the other, so the last switch the user touched is the one that stays.
  const show = useMutation({ mutationFn: (visibility: Visibility) => send('PATCH', { address, visibility }), onSuccess, scope: { id: `visibility:${address?.toLowerCase()}` } });
  return { query, save, show };
}
