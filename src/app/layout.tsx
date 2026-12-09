import type { Metadata } from 'next';
import dynamic from 'next/dynamic';
import { Geist, Geist_Mono, Inter, JetBrains_Mono, Hanken_Grotesk } from 'next/font/google';
import { THEME_INIT_SCRIPT } from '@/lib/design/theme';
import AppTopBar from '@/components/layout/AppTopBar';
import MobileBottomNav from '@/components/layout/MobileBottomNav';
import { Web3Provider } from '@/components/layout/Web3Provider';
import NetworkSwitcher from '@/components/wallet/NetworkSwitcher';
import TestnetBanner from '@/components/layout/TestnetBanner';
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

// Legacy fonts stay loaded until redesign Task 15 so unmigrated pages still render.
const jetBrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-jetbrains-mono',
  display: 'swap',
});

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
});

const hankenGrotesk = Hanken_Grotesk({
  subsets: ['latin'],
  variable: '--font-hanken',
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
      className={`${geist.variable} ${geistMono.variable} ${jetBrainsMono.variable} ${inter.variable} ${hankenGrotesk.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200"
        />
      </head>
      <body>
        <Web3Provider>
          <TestnetBanner />
          <AppTopBar />
          <NetworkSwitcher />
          {children}
          <MobileBottomNav />
        </Web3Provider>
        <Toaster
          position="bottom-right"
          containerClassName="!bottom-20 md:!bottom-4"
          toastOptions={{ className: '!bg-panel !text-ink !border !border-rule !rounded-lg !shadow-card !text-sm' }}
        />
      </body>
    </html>
  );
}
