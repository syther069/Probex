import type { Config } from 'tailwindcss';
import typography from '@tailwindcss/typography';

const role = (name: string) => `rgb(var(--c-${name}) / <alpha-value>)`;

// Probex roles (see src/lib/design/tokens.ts).
const probexColors = {
  'page': role('page'),
  'panel': role('panel'),
  'sunken': role('sunken'),
  'rule': role('rule'),
  'rule-strong': role('rule-strong'),
  'ink': role('ink'),
  'ink-2': role('ink-2'),
  'ink-3': role('ink-3'),
  'cta': role('cta'),
  'on-cta': role('on-cta'),
  'yes': role('yes'),
  'yes-subtle': role('yes-subtle'),
  'on-yes': role('on-yes'),
  'no': role('no'),
  'no-subtle': role('no-subtle'),
  'on-no': role('on-no'),
  'ai': role('ai'),
  'ai-subtle': role('ai-subtle'),
  'on-ai': role('on-ai'),
  'mark': role('mark'),
  'select': role('select'),
  'success': role('success'),
  'warning': role('warning'),
  'danger': role('danger'),
  'info': role('info'),
};

const config: Config = {
  content: [
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        ...probexColors,
      },
      // Radii from the master prompt: controls lg 12, cards xl 16, sheets 2xl 24.
      borderRadius: {
        "DEFAULT": "6px",
        "md": "8px",
        "lg": "12px",
        "xl": "16px",
        "2xl": "24px",
        "full": "9999px"
      },
      boxShadow: {
        "card": "0 1px 2px rgb(10 31 23 / 0.06), 0 24px 48px -28px rgb(10 31 23 / 0.22)",
        "lift": "0 2px 4px rgb(10 31 23 / 0.06), 0 32px 56px -28px rgb(10 31 23 / 0.3)",
        "pop": "0 2px 6px rgb(10 31 23 / 0.1), 0 40px 80px -32px rgb(10 31 23 / 0.4)",
        // Primary buttons and the active sidebar row: a 1px light edge on top and a soft drop below.
        "press": "inset 0 1px 0 rgb(255 255 255 / 0.16), 0 10px 24px -14px rgb(10 31 23 / 0.55)"
      },
      transitionTimingFunction: {
        "out-expo": "cubic-bezier(0.22, 1, 0.36, 1)",
        "in-std": "cubic-bezier(0.4, 0, 0.2, 1)"
      },
      maxWidth: {
        "page": "1440px",
        "reading": "72ch"
      },
      fontFamily: {
        sans: ["var(--font-geist)", "ui-sans-serif", "system-ui", "sans-serif"],
        mono: ["var(--font-geist-mono)", "ui-monospace", "SFMono-Regular", "monospace"]
      },
    },
  },
  plugins: [typography],
};

export default config;
