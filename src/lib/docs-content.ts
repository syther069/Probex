import 'server-only';

import fs from 'fs';
import path from 'path';
import { docsArticleMap, docsArticles, docsSections, getDocsHref, type DocsArticle } from '@/lib/docs-config';
import { ROADMAP, roadmapId } from '@/lib/docs-visuals';

export type DocsHeading = {
  depth: 2 | 3;
  id: string;
  text: string;
};

export type DocsSearchRecord = {
  title: string;
  description: string;
  href: string;
  /** The name of the section, as the sidebar shows it. */
  section: string;
  /** Title, description and keywords: what the page is about. */
  about: string;
  searchText: string;
};

const docsDirectory = path.join(process.cwd(), 'content', 'docs');

export function slugifyHeading(value: string) {
  return value
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

const readBody = (slug: string) => fs.readFileSync(path.join(docsDirectory, `${slug || 'index'}.md`), 'utf8').replace(/\r\n/g, '\n');

export function getDocsArticle(slug: string) {
  const article: DocsArticle | undefined = docsArticleMap.get(slug);
  if (!article) return null;
  const body = readBody(slug);
  // The roadmap picture has headings of its own, at the top of its page.
  const stages: DocsHeading[] = body.includes(':::visual roadmap') ? ROADMAP.map((s) => ({ depth: 2, id: roadmapId(s.label), text: s.label })) : [];
  return { article, body, headings: [...stages, ...extractHeadings(body)] };
}

export function extractHeadings(markdown: string): DocsHeading[] {
  const headings: DocsHeading[] = [];
  const seen = new Map<string, number>();

  for (const match of markdown.matchAll(/^(##|###)\s+(.+)$/gm)) {
    const text = match[2].replace(/\s+#+$/, '').trim();
    const baseId = slugifyHeading(text);
    const count = seen.get(baseId) ?? 0;
    seen.set(baseId, count + 1);
    headings.push({
      depth: match[1].length as 2 | 3,
      id: count === 0 ? baseId : `${baseId}-${count + 1}`,
      text,
    });
  }

  return headings;
}

/** Search reads the whole text of a page, not only its headings. Code and link targets are left out. */
export function getDocsSearchIndex(): DocsSearchRecord[] {
  return docsArticles.map((article) => {
    const words = readBody(article.slug).replace(/^:::code[\s\S]*?^:::$/gm, ' ').replace(/\]\([^)]*\)/g, ' ').replace(/[^\p{L}\p{N}.%$'\s-]/gu, ' ');
    return {
      title: article.title,
      description: article.description,
      href: getDocsHref(article.slug),
      section: docsSections.find((s) => s.id === article.section)?.label ?? '',
      about: [article.title, article.description, ...article.keywords].join(' ').toLowerCase(),
      searchText: [article.title, article.description, ...article.keywords, words].join(' ').toLowerCase().replace(/\s+/g, ' '),
    };
  });
}
