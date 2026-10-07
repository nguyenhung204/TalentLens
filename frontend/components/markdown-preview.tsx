'use client';

import React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownPreviewProps {
  content: string;
  className?: string;
  emptyFallback?: string;
}

export function MarkdownPreview({
  content,
  className = '',
  emptyFallback,
}: MarkdownPreviewProps) {
  const trimmed = (content || '').trim();

  if (!trimmed) {
    if (emptyFallback) {
      return (
        <p className="text-[13px] italic text-muted">
          {emptyFallback}
        </p>
      );
    }
    return null;
  }

  return (
    <div className={`markdown-content text-foreground/90 ${className}`}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mt-4 mb-2 pb-1.5 text-xl font-bold tracking-tight text-foreground border-b border-border/50 first:mt-0">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-3.5 mb-1.5 pb-1 text-lg font-semibold tracking-tight text-foreground border-b border-border/30 first:mt-0">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-3 mb-1 text-[15px] font-semibold tracking-tight text-foreground first:mt-0">
              {children}
            </h3>
          ),
          h4: ({ children }) => (
            <h4 className="mt-2.5 mb-1 text-[14px] font-semibold text-foreground first:mt-0">
              {children}
            </h4>
          ),
          p: ({ children }) => (
            <p className="my-2 text-[14px] leading-relaxed text-foreground/90">
              {children}
            </p>
          ),
          ul: ({ children }) => (
            <ul className="my-2 list-disc space-y-1 pl-5 text-[14px] text-foreground/90">
              {children}
            </ul>
          ),
          ol: ({ children }) => (
            <ol className="my-2 list-decimal space-y-1 pl-5 text-[14px] text-foreground/90">
              {children}
            </ol>
          ),
          li: ({ children }) => (
            <li className="leading-relaxed">
              {children}
            </li>
          ),
          strong: ({ children }) => (
            <strong className="font-semibold text-foreground">
              {children}
            </strong>
          ),
          em: ({ children }) => (
            <em className="italic text-foreground/95">
              {children}
            </em>
          ),
          del: ({ children }) => (
            <del className="line-through text-muted">
              {children}
            </del>
          ),
          blockquote: ({ children }) => (
            <blockquote className="my-2.5 rounded-r border-l-2 border-accent/60 bg-surface-raised/40 py-1.5 pl-3.5 italic text-muted text-[13px]">
              {children}
            </blockquote>
          ),
          hr: () => (
            <hr className="my-4 border-border/60" />
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline underline-offset-2 hover:text-accent-hover transition-colors"
            >
              {children}
            </a>
          ),
          pre: ({ children }) => (
            <pre className="my-2.5 overflow-x-auto rounded-lg border border-border/60 bg-surface-raised p-3 text-[13px] font-mono leading-snug">
              {children}
            </pre>
          ),
          code: ({ className: codeClassName, children, ...props }) => {
            const isBlock = /language-/.test(codeClassName || '') || String(children).includes('\n');
            if (isBlock) {
              return (
                <code className={`font-mono text-[13px] text-foreground ${codeClassName || ''}`} {...props}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className="rounded bg-surface-raised px-1.5 py-0.5 font-mono text-[12px] text-accent border border-border/50"
                {...props}
              >
                {children}
              </code>
            );
          },
          table: ({ children }) => (
            <div className="my-3 overflow-x-auto rounded-md border border-border">
              <table className="min-w-full divide-y divide-border text-left text-sm">
                {children}
              </table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-surface-raised">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="px-3 py-2 text-xs font-semibold uppercase tracking-wider text-muted">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-t border-border/40 px-3 py-2 text-sm text-foreground/90">
              {children}
            </td>
          ),
        }}
      >
        {trimmed}
      </ReactMarkdown>
    </div>
  );
}
