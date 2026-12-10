import fs from 'node:fs';
import path from 'node:path';
import Markdown from 'react-markdown';
import PageContainer from '@/components/layout/PageContainer';
import Footer from '@/components/layout/Footer';
import { PROSE } from '@/components/ui/prose';

/** A long-form page rendered from a Markdown file in the repository root (terms, privacy, whitepaper). */
export default function MarkdownPage({ file }: { file: string }) {
  const source = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
  return (
    <>
      <PageContainer width="reading" className="pt-10 pb-16">
        <article className={PROSE}>
          <Markdown>{source}</Markdown>
        </article>
      </PageContainer>
      <Footer />
    </>
  );
}
