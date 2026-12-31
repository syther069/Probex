import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Geist, Geist_Mono } from 'next/font/google';
import { THEME_INIT_SCRIPT } from '@/lib/design/theme';
import { NETWORK_INIT_SCRIPT, networkSwitchOn } from '@/lib/network-selection';
import { NetworkProvider } from '@/components/network/NetworkProvider';
import { NetworkSwitchHost } from '@/components/network/NetworkSwitchHost';
import AppFrame from '@/components/layout/AppFrame';
import NetworkBar from '@/components/network/NetworkBar';
import MobileBottomNav from '@/components/layout/MobileBottomNav';
import { Web3Provider } from '@/components/layout/Web3Provider';
import NetworkSwitcher from '@/components/wallet/NetworkSwitcher';
import { SITE_URL } from '@/lib/site-url';
import './globals.css';

const geist = Geist({
  subsets: ['latin'],
  variable: '--font-geist',
  display: 'swap',
});

const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-geist-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: 'Probex',
  description: 'AI forecasts you can trade. Built on Arc.',
  openGraph: { siteName: 'Probex', title: 'Probex', description: 'AI forecasts you can trade. Built on Arc.' },
};

export const viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: 'rgb(10 31 23)' },
    { media: '(prefers-color-scheme: light)', color: 'rgb(242 239 230)' },
  ],
};

import { Toaster } from 'react-hot-toast';

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      data-net-bar={networkSwitchOn() ? '' : undefined}
      className={`${geist.variable} ${geistMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        {networkSwitchOn() && <script dangerouslySetInnerHTML={{ __html: NETWORK_INIT_SCRIPT }} />}
      </head>
      <body>
        <NetworkProvider>
          <Web3Provider>
            <NetworkSwitchHost>
              <NetworkSwitcher />
              <NetworkBar />
              <AppFrame>{children}</AppFrame>
              <MobileBottomNav />
            </NetworkSwitchHost>
          </Web3Provider>
        </NetworkProvider>
        <Toaster
          position="bottom-right"
          containerClassName="!bottom-20 md:!bottom-4"
          toastOptions={{ className: '!bg-panel !text-ink !border !border-rule !rounded-lg !shadow-card !text-sm' }}
        />
      </body>
    </html>
  );
}
