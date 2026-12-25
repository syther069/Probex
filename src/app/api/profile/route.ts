import { NextResponse } from 'next/server';
import { isAddress, type Address } from 'viem';
import { getSessionSecret, readSessionAddressFromRequest } from '@/lib/account-session';
import { checkProfile, readVisibility, type OwnProfile, type ProfileErrors } from '@/lib/profile-rules';
import { ProfileStoreError, readOwnProfile, readPublicFields, saveProfile, saveVisibility } from '@/lib/profile-store';
import { readV1Profile, v1NameOwner, type OldProfile } from '@/lib/profile-v1';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * A user's own profile, private fields included. Every call names the address it is for, and it has to be the address of the
 * signed session cookie: so a wallet never reads or changes another wallet's profile, not even right after switching. No call
 * needs a signature. What others see is made in profile-public.ts, never here.
 */
export type OwnProfileAnswer = {
  profile: OwnProfile | null;
  /** From the first contract, only while there is no stored profile. */
  old: OldProfile | null;
  /** False while profiles cannot be stored. */
  canSave: boolean;
};

const MAX_BODY = 32_000;
const TAKEN: ProfileErrors = { username: 'This username is taken. Try another one.' };
const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
const badRequest = () => answer({ error: 'This request is not valid' }, 400);
const unavailable = () => answer({ error: 'Profiles cannot be saved right now. Your trades and funds are not affected.', code: 'unavailable' }, 503);

/** The refusal when this request is not from the signed-in owner of `address`, else null. */
function refusal(req: Request, address: unknown): NextResponse | null {
  if (!getSessionSecret()) return answer({ error: 'Profiles cannot be edited yet', code: 'off' }, 503);
  const session = readSessionAddressFromRequest(req);
  if (!session || typeof address !== 'string' || session.toLowerCase() !== address.toLowerCase()) {
    return answer({ error: 'Sign in with this wallet to see and edit its profile', code: 'signed-out' }, 401);
  }
  return null;
}

async function bodyOf(req: Request): Promise<Record<string, unknown> | null | 'too-big'> {
  const text = await req.text();
  if (text.length > MAX_BODY) return 'too-big';
  try {
    const body: unknown = JSON.parse(text);
    return body && typeof body === 'object' ? body as Record<string, unknown> : null;
  } catch { return null; }
}

/** An old name belongs to its owner until that owner has a new profile, with whatever name. */
async function heldOnV1(username: string, address: string): Promise<boolean> {
  const holder = await v1NameOwner(username);
  return holder !== null && holder.toLowerCase() !== address.toLowerCase() && (await readPublicFields(holder)) === null;
}

export async function GET(req: Request) {
  const address = new URL(req.url).searchParams.get('address') ?? '';
  const refused = refusal(req, address);
  if (refused) return refused;
  let profile: OwnProfile | null = null;
  let canSave = true;
  try {
    profile = await readOwnProfile(address);
  } catch { canSave = false; }
  const old = profile ? null : await readV1Profile(address as Address).catch(() => null);
  return answer({ profile, old, canSave } satisfies OwnProfileAnswer);
}

/** Creates or replaces the profile. `visibility` is sent only while creating one. */
export async function PUT(req: Request) {
  const body = await bodyOf(req);
  if (body === 'too-big') return answer({ error: 'This profile is too long' }, 413);
  const address = body?.address;
  const refused = refusal(req, address);
  if (refused) return refused;
  if (!body || !isAddress(String(address))) return badRequest();
  const visibility = body.visibility === undefined ? null : readVisibility(body.visibility);
  if (body.visibility !== undefined && !visibility) return badRequest();
  const checked = checkProfile(body.profile);
  if (!checked.ok) return answer({ error: 'Some fields need a change', errors: checked.errors }, 400);
  const { values } = checked;
  try {
    if (values.username && values.username !== (await readOwnProfile(String(address)))?.username) {
      const held = await heldOnV1(values.username, String(address)).catch((error: unknown) => { if (error instanceof ProfileStoreError) throw error; return null; });
      if (held === null) return answer({ error: 'The username could not be checked just now. Try again in a moment.', code: 'try-again' }, 503);
      if (held) return answer({ error: TAKEN.username, errors: TAKEN }, 409);
    }
    return answer({ profile: await saveProfile(String(address), values, visibility) });
  } catch (error) {
    if (error instanceof ProfileStoreError && error.problem === 'username-taken') return answer({ error: TAKEN.username, errors: TAKEN }, 409);
    return unavailable();
  }
}

/** Changes what is public. */
export async function PATCH(req: Request) {
  const body = await bodyOf(req);
  if (body === 'too-big') return badRequest();
  const refused = refusal(req, body?.address);
  if (refused) return refused;
  const visibility = readVisibility(body?.visibility);
  if (!visibility) return badRequest();
  try {
    const profile = await saveVisibility(String(body?.address), visibility);
    return profile ? answer({ profile }) : answer({ error: 'Create your profile first' }, 404);
  } catch { return unavailable(); }
}
