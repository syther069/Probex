import { Wallet } from 'lucide-react';

export type WalletBrand = 'rabby' | 'metamask' | 'coinbase' | 'okx' | 'phantom' | 'trust' | 'walletconnect' | 'generic';

/**
 * Third-party wallet marks. Their colors belong to each wallet's brand, so this file is the one place outside the
 * token system allowed to hold hex colors (see BRAND_ASSET_FILES in src/lib/design/guard-scan.ts).
 */
export function WalletIcon({ brand, iconUrl }: { brand: WalletBrand; iconUrl?: string }) {
  if (iconUrl) {
    return (
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rule bg-panel p-1.5 shadow-inner">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={iconUrl} alt={brand} className="h-full w-full object-contain rounded-lg" />
      </span>
    );
  }

  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-rule bg-panel shadow-inner">
      {brand === 'metamask' && (
        <svg viewBox="0 0 318.6 318.6" width="22" height="22" role="img" fill="none">
          <path fill="#E17726" d="m274.1 35.5-99.5 73.9L194 65.4z" />
          <path fill="#E27625" d="m44.5 35.5 98.9 74.5-18.7-44.6z" />
          <path fill="#E27625" d="m238.3 206.8-27.4 41.6 57.6 15.8 16.5-56.6z" />
          <path fill="#E27625" d="m33.6 207.6 16.4 56.6 57.8-15.8-27.5-41.6z" />
          <path fill="#E27625" d="m93.6 136.2-16.1 24.3 56.4 2.5-.9-60.6z" />
          <path fill="#E27625" d="m225 136.2-39.9-34.3-.8 61.1 56.8-2.5z" />
          <path fill="#F5841F" d="m96.7 247.6 34.7-16.8-29.6-23.1z" />
          <path fill="#F5841F" d="m187.2 230.8 34.6 16.8-5.1-40.4z" />
          <path fill="#763D16" d="m221.8 247.6-34.6-16.8 2.6 22.9v9.7z" />
          <path fill="#763D16" d="m96.7 247.6 32 15.8v-9.7l2.6-22.9z" />
          <path fill="#F5841F" d="m129.5 220.8-27.7-8.1 19.8 9.5z" />
          <path fill="#F5841F" d="m189.1 220.8 8.6-1.4 19.2 9.5z" />
          <path fill="#C0AD9E" d="m96.7 247.6 5.1-40.9-32.3 1.2z" />
          <path fill="#C0AD9E" d="m216.7 207.9 5.1 40.9 27.2-40.4z" />
          <path fill="#161616" d="m241.8 177.3-56.8 2.5 5.2 28.1 8.6-1.4 20 9.7z" />
          <path fill="#161616" d="m101.8 217.4 19.8-9.7 7.9 1.4 5.2-28.1-56.4-2.5z" />
          <path fill="#763D16" d="m77.5 160.5 24.3 47.4-.5-1.2z" />
          <path fill="#763D16" d="m216.7 207.9v-1.2l24.3-47.4z" />
          <path fill="#F5841F" d="m133.3 162.9-4.8 17.5 6.6 34.3 1.2-45.1z" />
          <path fill="#F5841F" d="m185.3 162.9-3 6.7 1.2 45.1 6.6-34.3z" />
          <path fill="#F5841F" d="m189.8 207.2-6.6 34.3 4.6 2.3 22.9-19.1.5-16.1z" />
          <path fill="#F5841F" d="m101.8 217.4.5 16.1 22.9 19.1 4.6-2.3-6.6-34.3z" />
          <path fill="#393939" d="m189.8 273.4v-9.7l-4.6-2.3h-51.8l-4.6 2.3v9.7l-32.1-15.8 11.5 9.4 24.2 16.8h58.8l24.2-16.8 11.5-9.4z" />
          <path fill="#D7C1B3" d="m187.2 230.8-4.6 3.4-3.5 29.5 4.6 2.3h5.1v-9.7l-1.6-25.5z" />
          <path fill="#D7C1B3" d="m136.3 234.2-4.6-3.4-1.6 25.5v9.7h5.1l4.6-2.3-3.5-29.5z" />
          <path fill="#233447" d="m214.8 176.6-20-9.7-9.5-30.7 39.9 34.3z" />
          <path fill="#233447" d="m93.6 136.2 39.9 30.7-20 9.7-19.9-40.4z" />
          <path fill="#CD6116" d="m278.3 114.2 8.5-41.9-12.7-36.8-98.9 73.9 38.3 32 53.6 15.6 11.8-13.8-4.9-3.5 7.7-6.8-6.1-4.7 7.7-5.5z" />
          <path fill="#CD6116" d="m44.5 35.5-12.7 36.8 8.5 41.9-4.5 1.1 7.7 5.5-6.1 4.7 7.7 6.8-4.9 3.5 11.8 13.8 53.6-15.6 38.3-32z" />
        </svg>
      )}
      {brand === 'coinbase' && (
        <svg viewBox="0 0 48 48" width="22" height="22" role="img">
          <circle cx="24" cy="24" r="22" fill="#0052FF" />
          <path fill="#fff" d="M24 34.5c-5.8 0-10.5-4.7-10.5-10.5S18.2 13.5 24 13.5c5.2 0 9.5 3.8 10.3 8.7H27a3.7 3.7 0 0 0-3-1.5 3.3 3.3 0 1 0 0 6.6 3.7 3.7 0 0 0 3-1.5h7.3c-.8 4.9-5.1 8.7-10.3 8.7z" />
        </svg>
      )}
      {brand === 'rabby' && (
        <svg viewBox="0 0 48 48" width="22" height="22" role="img" fill="none">
          <rect x="6" y="9" width="36" height="30" rx="14" fill="#7C8CFF" />
          <path fill="#EEF2FF" d="M14 24c0-8 5-13 10-13s10 5 10 13v3c0 6-4 10-10 10s-10-4-10-10z" />
          <path fill="#EEF2FF" d="M17 16 12 10c-.5-.6-.1-1.5.7-1.4l8 1.1zM31 16l5-6c.5-.6.1-1.5-.7-1.4l-8 1.1z" />
          <path fill="#7181F4" d="M11 25c6-5 12-5 18-1 3 2 6 2 8 1-2 7-7 11-14 11-6 0-10-4-12-11z" />
          <circle cx="20" cy="25" r="2" fill="#fff" />
          <circle cx="28" cy="25" r="2" fill="#fff" />
        </svg>
      )}
      {brand === 'okx' && (
        <svg viewBox="0 0 48 48" width="22" height="22" role="img">
          <rect width="48" height="48" rx="12" fill="#050505" />
          <path fill="#fff" d="M10 10h10v10H10zM28 10h10v10H28zM19 19h10v10H19zM10 28h10v10H10zM28 28h10v10H28z" />
        </svg>
      )}
      {brand === 'phantom' && (
        <svg viewBox="0 0 48 48" width="22" height="22" role="img">
          <rect width="48" height="48" rx="12" fill="#AB9FF2" />
          <path fill="#fff" d="M12 28.2c0-9.3 6.9-16.2 16-16.2 8.6 0 14 5.8 14 13.8 0 6.4-3.8 10.9-8.7 10.9-2 0-3.5-.8-4.3-2.1-1.3 1.8-3.3 2.9-5.7 2.9H12z" />
          <circle cx="31.5" cy="23.5" r="1.8" fill="#AB9FF2" />
          <circle cx="37" cy="23.5" r="1.8" fill="#AB9FF2" />
        </svg>
      )}
      {brand === 'trust' && (
        <svg viewBox="0 0 48 48" width="22" height="22" role="img">
          <path fill="#0500FF" d="M24 5 39 10v11c0 10.4-5.8 18.1-15 22-9.2-3.9-15-11.6-15-22V10z" />
          <path fill="#16C8FF" d="M24 5v38c9.2-3.9 15-11.6 15-22V10z" />
        </svg>
      )}
      {brand === 'generic' && <Wallet size={18} className="text-mark" strokeWidth={2} />}
    </span>
  );
}
