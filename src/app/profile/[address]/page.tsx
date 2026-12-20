import { notFound } from 'next/navigation';
import { isAddress } from 'viem';
import ProfileClient from '../ProfileClient';

export default async function PublicProfilePage({
  params,
}: {
  params: Promise<{ address: string }>;
}) {
  const { address } = await params;
  if (!isAddress(address)) notFound();
  return <ProfileClient walletAddress={address} isPublic={true} />;
}
