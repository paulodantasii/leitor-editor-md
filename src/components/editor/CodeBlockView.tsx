import React, { useState, useRef, useEffect } from 'react';
import { NodeViewWrapper, NodeViewContent, type NodeViewProps } from '@tiptap/react';
import { Copy, Check, FileText, Code2 } from 'lucide-react';
import { copyTextToClipboard } from '../../services/highlightCommentsService';

export const CodeBlockView: React.FC<NodeViewProps> = ({ node }) => {
  const [copied, setCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const language =
    typeof node.attrs?.language === 'string' && node.attrs.language.trim().length > 0
      ? node.attrs.language.trim()
      : null;

  const handleCopy = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const ok = await copyTextToClipboard(node.textContent || '');
    if (!ok) return;

    setCopied(true);
    if (resetTimerRef.current) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      setCopied(false);
      resetTimerRef.current = null;
    }, 2000);
  };

  return (
    <NodeViewWrapper className="code-block-wrapper relative my-6 rounded-xl overflow-hidden bg-slate-50/95 dark:bg-slate-900/75 text-slate-800 dark:text-slate-100 border border-slate-200/90 dark:border-slate-700/70 shadow-xs transition-colors focus-within:border-blue-400/70 dark:focus-within:border-blue-500/50 print:bg-transparent print:border-0 print:shadow-none">
      <div
        contentEditable={false}
        className="code-block-header flex items-center justify-between px-3.5 py-2 bg-slate-100/85 dark:bg-slate-800/80 border-b border-slate-200/80 dark:border-slate-700/60 select-none print:hidden"
      >
        <span className="inline-flex items-center gap-1.5 text-xs font-medium tracking-wide text-slate-500 dark:text-slate-400">
          {language ? (
            <>
              <Code2 className="w-3.5 h-3.5 opacity-75" />
              <span className="font-mono">{language}</span>
            </>
          ) : (
            <>
              <FileText className="w-3.5 h-3.5 opacity-75" />
              <span>Bloco de texto</span>
            </>
          )}
        </span>

        <button
          type="button"
          data-code-copy-btn="true"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleCopy}
          aria-label={copied ? 'Código copiado' : 'Copiar código'}
          title={copied ? 'Copiado!' : 'Copiar conteúdo do bloco'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
            copied
              ? 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/40'
              : 'bg-white hover:bg-slate-50 dark:bg-slate-700/60 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-200 border border-slate-200/90 dark:border-slate-600/50 shadow-2xs'
          }`}
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Copiado</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5" />
              <span>Copiar</span>
            </>
          )}
        </button>
      </div>

      <pre className="!my-0 !rounded-none !border-0 !bg-transparent">
        <NodeViewContent as="code" />
      </pre>
    </NodeViewWrapper>
  );
};
