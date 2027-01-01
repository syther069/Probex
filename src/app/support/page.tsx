import type { Metadata } from 'next';
import PageContainer from '@/components/layout/PageContainer';
import Card from '@/components/ui/Card';
import { ArrowUpRight, Book, ChatLines, CheckCircle, Github, ShieldCheck, TriangleAlert, type Icon } from '@/components/ui/icons';
import { GITHUB_URL, X_URL } from '@/lib/links';
import SiteLink, { isDocsHref } from '@/components/ui/SiteLink';
import SupportForm from './SupportForm';

export const metadata: Metadata = {
  title: 'Support | Probex',
  description: 'Get help with Probex: common questions, disputes, and how to reach us.',
};

const HELP: { icon: Icon; title: string; text: string; href: string; action: string }[] = [
  { icon: Book, title: 'Find an answer', text: 'Short answers about trading, results, claims and accounts.', href: '/docs/faq', action: 'Questions and answers' },
  { icon: CheckCircle, title: 'A result looks wrong', text: 'Dispute it on the market page while the time is running. Writing to us does not stop the clock.', href: '/docs/disputes-and-voids', action: 'How to dispute' },
  { icon: TriangleAlert, title: 'Unfair trading or a bad question', text: 'Read what is not allowed, then send us the link of the market.', href: '/docs/fair-play', action: 'Fair play rules' },
  { icon: Github, title: 'Something is broken', text: 'Open an issue on GitHub. Everyone can read it, so leave out private details.', href: `${GITHUB_URL}/issues`, action: 'Open an issue' },
  { icon: ChatLines, title: 'Ask us', text: 'Write to us on X.', href: X_URL, action: 'Probex on X' },
  { icon: ShieldCheck, title: 'You found a security problem', text: 'Please do not post it in public. Our security page explains how to report it.', href: `${GITHUB_URL}/blob/main/SECURITY.md`, action: 'Report in private' },
];

export default function SupportPage() {
  return (
    <PageContainer className="max-w-[960px] pb-24 pt-8 md:pb-16">
      <h1 className="text-[28px] font-semibold tracking-[-0.02em] text-ink sm:text-[32px]">Support</h1>
      <p className="mt-1 max-w-reading text-sm text-ink-2">Choose what you need. Probex is a test product run by a small team, so an answer can take some time.</p>
      <ul className="mt-6 grid gap-3 sm:grid-cols-2">
        {HELP.map(({ icon: HelpIcon, title, text, href, action }) => {
          const external = href.startsWith('https://');
          return (
            <Card as="li" key={title} className="flex flex-col">
              <HelpIcon size={20} className="text-ink-2" />
              <h2 className="mt-3 text-base font-semibold text-ink">{title}</h2>
              <p className="mt-1 flex-1 text-sm leading-relaxed text-ink-2">{text}</p>
              <SiteLink
                href={href} target={external ? '_blank' : undefined} rel={external ? 'noopener noreferrer' : undefined}
                className="mt-3 inline-flex min-h-11 items-center gap-1.5 self-start rounded-md text-sm font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
              >
                {action}
                {(external || isDocsHref(href)) && <ArrowUpRight size={15} />}
                {external && <span className="sr-only">(opens in a new tab)</span>}
              </SiteLink>
            </Card>
          );
        })}
      </ul>
      <SupportForm />
      <p className="mt-6 rounded-xl border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning">
        We never ask for a seed phrase, a private key or a passkey code. Anyone who asks for one is not from Probex.
      </p>
    </PageContainer>
  );
}
