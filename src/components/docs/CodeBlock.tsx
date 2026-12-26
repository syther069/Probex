'use client';

import { useState } from 'react';
import { Check, Copy, ExternalLink } from 'lucide-react';

export default function CodeBlock({ code, language, href }: { code: string; language?: string; href?: string }) {
  const [copied, setCopied] = useState(false);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback
    }
  }

  return (
    <div className="group my-6 overflow-hidden rounded-xl border border-rule bg-sunken">
      {/* Code Header Bar */}
      <div className="flex min-h-10 items-center justify-between border-b border-rule bg-page px-4 py-1.5">
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1.5 rounded font-mono text-xs text-ink-2 underline-offset-4 hover:text-ink hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink">
            <span className="truncate">{language}</span><ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
          </a>
        ) : <span className="font-mono text-xs text-ink-2">{language || 'code'}</span>}
        <button
          type="button"
          onClick={copyCode}
          className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11px] text-ink-2 transition-colors hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
          aria-label="Copy code block to clipboard"
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-ink" />
              <span className="text-ink">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>

      {/* Code Content */}
      <pre className="overflow-x-auto p-4 font-mono text-[13px] leading-relaxed text-ink custom-scrollbar">
        <code>{code}</code>
      </pre>
    </div>
  );
}


