import { NextResponse } from 'next/server';
import { getSql } from '@/lib/db';
import { getSessionSecret, readSessionAddressFromRequest } from '@/lib/account-session';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function hasValidImageSignature(type: string, bytes: Uint8Array) {
  if (type === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'image/png') return bytes.slice(0, 8).every((value, index) => value === [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a][index]);
  if (type === 'image/webp') {
    return String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
      && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  }
  return false;
}

export async function POST(req: Request) {
  try {
    const apiKey = process.env.IMGBB_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        { error: 'Profile image uploads are temporarily unavailable' },
        { status: 503 },
      );
    }

    // The address comes only from the signed session cookie, so a photo never needs its own signature.
    if (!getSessionSecret()) {
      return NextResponse.json({ error: 'Sign-in is temporarily unavailable' }, { status: 503 });
    }
    const walletAddress = readSessionAddressFromRequest(req);
    if (!walletAddress) {
      return NextResponse.json({ error: 'Sign in to upload a profile image' }, { status: 401 });
    }

    const contentLength = Number(req.headers.get('content-length') ?? 0);
    if (!Number.isSafeInteger(contentLength) || contentLength <= 0) {
      return NextResponse.json({ error: 'Content-Length is required' }, { status: 411 });
    }
    if (contentLength > MAX_IMAGE_BYTES + 64 * 1024) {
      return NextResponse.json({ error: 'Image must be 2 MB or smaller' }, { status: 413 });
    }

    const formData = await req.formData();
    const image = formData.get('image');

    if (!(image instanceof File)) {
      return NextResponse.json({ error: 'Image file is required' }, { status: 400 });
    }

    if (!ALLOWED_IMAGE_TYPES.has(image.type)) {
      return NextResponse.json(
        { error: 'Only JPEG, PNG, and WebP images are allowed' },
        { status: 415 },
      );
    }

    if (image.size <= 0 || image.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: 'Image must be 2 MB or smaller' }, { status: 413 });
    }

    const imageBuffer = await image.arrayBuffer();
    const imageBytes = new Uint8Array(imageBuffer);
    if (!hasValidImageSignature(image.type, imageBytes)) {
      return NextResponse.json({ error: 'File content does not match its image type' }, { status: 415 });
    }

    // The daily limit table keys on a unique value.
    const uploadId = `session:${crypto.randomUUID()}`;
    const sql = getSql();
    const authorizationRows = await sql`
      with recent as (
        select count(*)::int as count from profile_uploads
        where lower(wallet_address) = lower(${walletAddress}) and created_at > now() - interval '24 hours'
      ), inserted as (
        insert into profile_uploads (signature, wallet_address)
        select ${uploadId}, ${walletAddress.toLowerCase()}
        from recent where recent.count < 10
        on conflict (signature) do nothing
        returning signature
      )
      select count(*)::int as count from inserted
    `;
    if (Number(authorizationRows[0]?.count ?? 0) !== 1) {
      return NextResponse.json({ error: 'You can upload 10 photos a day. Try again tomorrow.' }, { status: 429 });
    }

    const uploadData = new FormData();
    uploadData.append('image', new Blob([imageBuffer], { type: image.type }), 'photo');

    const res = await fetch(`https://api.imgbb.com/1/upload?key=${apiKey}`, {
      method: 'POST',
      body: uploadData,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });

    const json = await res.json().catch(() => null);
    if (!res.ok || !json.success) {
      console.error('ImgBB upload failed:', res.status, json?.error?.message ?? 'Unknown provider error');
      return NextResponse.json(
        { error: 'Failed to upload profile image' },
        { status: 502 },
      );
    }

    return NextResponse.json({
      success: true,
      url: json.data.url,
      display_url: json.data.display_url,
    }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    console.error('Profile image upload failed:', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json({ error: 'Failed to upload profile image' }, { status: 500 });
  }
}
