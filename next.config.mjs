import { PHASE_DEVELOPMENT_SERVER } from 'next/constants.js';

const scriptSources = ["'self'", "'unsafe-inline'"];
if (process.env.NODE_ENV !== 'production') scriptSources.push("'unsafe-eval'");

/** `local`: the browser may also talk to the private chain on this computer (src/lib/exchange/local.ts). */
const securityHeaders = (local) => [
  {
    key: 'Content-Security-Policy',
    value: [
      "default-src 'self'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "form-action 'self'",
      `script-src ${scriptSources.join(' ')}`,
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob: https://i.ibb.co",
      `connect-src 'self' https: wss:${local ? ' http://127.0.0.1:8545' : ''}`,
      "frame-src 'none'",
      "upgrade-insecure-requests",
    ].join('; '),
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'X-Frame-Options',
    value: 'DENY',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), browsing-topics=()',
  },
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=31536000; includeSubDomains',
  },
  {
    key: 'Cross-Origin-Opener-Policy',
    value: 'same-origin-allow-popups',
  },
];

/** @type {(local: boolean) => import('next').NextConfig} */
const nextConfig = (local) => ({
  ...(local ? { env: { NEXT_PUBLIC_EXCHANGE_LOCAL: 'true' } } : {}),
  reactStrictMode: true,
  poweredByHeader: false,
  // Old address kept working; answered before any page renders, so it is a real 308.
  async redirects() {
    // Docs pages that moved in the rewrite of 2026-12-26. Temporary, so a page can take an old address again.
    const docs = { 'getting-started': 'first-trade', 'first-prediction': 'first-trade', 'follow-vs-fade': 'older-markets', 'odds-and-payouts': 'prices-and-payouts', 'resolution-and-claims': 'settlement', 'ai-signals': 'ai-forecast', api: 'read-data' };
    return [
      { source: '/dashboard', destination: '/markets', permanent: true },
      { source: '/guide', destination: '/docs/first-trade', permanent: false },
      { source: '/ai-leaderboard', destination: '/analytics', permanent: false },
      ...Object.entries(docs).map(([from, to]) => ({ source: `/docs/${from}`, destination: `/docs/${to}`, permanent: false })),
    ];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders(local),
      },
    ];
  },
  experimental: {
    optimizePackageImports: [
      'lucide-react',
      'viem',
      '@tanstack/react-query',
      'recharts',
    ],
  },
  images: {
    remotePatterns: [],
  },
  webpack: (config) => {
    // Circle Kit's logger optionally requires pino-pretty, which is not needed
    // in browser or edge bundles.
    config.resolve.fallback = {
      ...config.resolve.fallback,
      'pino-pretty': false,
    };
    return config;
  },
});

/** EXCHANGE_LOCAL_URL opens the mainnet pages in the development server only. A build never sees it. */
export default (phase) => nextConfig(phase === PHASE_DEVELOPMENT_SERVER && Boolean(process.env.EXCHANGE_LOCAL_URL?.trim()));


