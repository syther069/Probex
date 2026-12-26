'use client';

import { useState } from 'react';
import Button from '@/components/ui/Button';
import { Check, Copy } from '@/components/ui/icons';

/** Copies the words of the page, with its title and address. */
export default function DocsCopyPage() {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    const article = document.getElementById('docs-article');
    if (!article) return;
    try {
      await navigator.clipboard.writeText(`${document.querySelector('h1')?.textContent ?? ''}\n${window.location.href}\n\n${article.innerText}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { /* The browser refused the clipboard: nothing was copied, so nothing is said. */ }
  };
  return (
    <Button variant="secondary" size="sm" onClick={() => void copy()} icon={copied ? <Check size={15} /> : <Copy size={15} />}>
      <span aria-live="polite">{copied ? 'Copied' : 'Copy page'}</span>
    </Button>
  );
}
