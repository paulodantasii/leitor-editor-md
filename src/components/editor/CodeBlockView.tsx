import React, { useState, useRef, useEffect, useLayoutEffect, useMemo } from 'react';
import { NodeViewWrapper, NodeViewContent, type NodeViewProps } from '@tiptap/react';
import { Copy, Check, FileText, Code2, ChevronDown, ChevronUp } from 'lucide-react';
import { copyTextToClipboard } from '../../services/highlightCommentsService';

export const CODE_BLOCK_PREVIEW_LINES = 5;

function countLines(text: string): number {
  if (!text) return 1;
  const normalized = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (!normalized) return 1;
  return normalized.split('\n').length;
}

export const CodeBlockView: React.FC<NodeViewProps> = ({ node, editor, getPos }) => {
  const rawText = node.textContent || '';
  const lineCount = useMemo(() => countLines(rawText), [rawText]);

  const [copied, setCopied] = useState(false);
  const [isExpanded, setIsExpanded] = useState(false);
  const [isCollapsible, setIsCollapsible] = useState(() => lineCount > CODE_BLOCK_PREVIEW_LINES);

  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const bodyContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  // Mede altura real do <pre> para detectar também blocos com poucas quebras de linha mas linhas longas quebradas (wrap)
  useLayoutEffect(() => {
    const preEl = preRef.current;
    if (!preEl) return;

    const measure = () => {
      const cs = window.getComputedStyle(preEl);
      const fontSize = Number.parseFloat(cs.fontSize) || 15;
      const lineHeight = Number.parseFloat(cs.lineHeight) || fontSize * 1.65;
      const paddingTop = Number.parseFloat(cs.paddingTop) || 0;
      const paddingBottom = Number.parseFloat(cs.paddingBottom) || 0;
      const collapsedMaxHeight =
        lineHeight * CODE_BLOCK_PREVIEW_LINES + paddingTop + paddingBottom;

      const exceedsPreview =
        lineCount > CODE_BLOCK_PREVIEW_LINES || preEl.scrollHeight > collapsedMaxHeight + 6;

      setIsCollapsible(exceedsPreview);
    };

    measure();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(preEl);
      return () => observer.disconnect();
    }
    return undefined;
  }, [lineCount, rawText]);

  // Escuta evento customizado disparado pela busca (Ctrl+F) para expandir este bloco automaticamente
  useEffect(() => {
    const el = bodyContainerRef.current;
    if (!el) return;

    const handleExpandRequest = () => {
      setIsExpanded(true);
    };

    el.addEventListener('editor:expand-code-block', handleExpandRequest);
    return () => el.removeEventListener('editor:expand-code-block', handleExpandRequest);
  }, []);

  // Em Modo Edição, expande automaticamente se o cursor entrar neste bloco retraído
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;

    const handleSelectionUpdate = () => {
      if (!editor.isEditable || isExpanded || !isCollapsible) return;
      const pos = typeof getPos === 'function' ? getPos() : undefined;
      if (typeof pos !== 'number') return;

      const { from, to } = editor.state.selection;
      const nodeEnd = pos + node.nodeSize;
      if (from >= pos && to <= nodeEnd) {
        setIsExpanded(true);
      }
    };

    editor.on('selectionUpdate', handleSelectionUpdate);
    return () => {
      editor.off('selectionUpdate', handleSelectionUpdate);
    };
  }, [editor, getPos, isExpanded, isCollapsible, node.nodeSize]);

  const language =
    typeof node.attrs?.language === 'string' && node.attrs.language.trim().length > 0
      ? node.attrs.language.trim()
      : null;

  const isCollapsed = isCollapsible && !isExpanded;

  const handleCopy = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();

    const ok = await copyTextToClipboard(rawText);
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

  const handleToggleExpand = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsExpanded((prev) => !prev);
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

      <div
        ref={bodyContainerRef}
        data-code-collapsed={isCollapsed ? 'true' : 'false'}
        className="relative"
      >
        <pre
          ref={preRef}
          className={`!my-0 !rounded-none !border-0 !bg-transparent ${
            isCollapsed ? 'code-block-pre-collapsed' : ''
          }`}
        >
          <NodeViewContent as="code" />
        </pre>

        {isCollapsed && (
          <div
            contentEditable={false}
            aria-hidden="true"
            className="code-block-fade pointer-events-none absolute inset-x-0 bottom-0 h-12 print:hidden"
          />
        )}
      </div>

      {isCollapsible && (
        <button
          type="button"
          contentEditable={false}
          data-code-expand-btn="true"
          onMouseDown={(e) => e.preventDefault()}
          onClick={handleToggleExpand}
          aria-expanded={isExpanded}
          aria-label={isExpanded ? 'Recolher código' : 'Expandir código'}
          className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 text-xs font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 bg-slate-100/75 hover:bg-slate-200/70 dark:bg-slate-800/70 dark:hover:bg-slate-800 border-t border-slate-200/80 dark:border-slate-700/60 transition-colors select-none cursor-pointer print:hidden"
        >
          {isExpanded ? (
            <>
              <ChevronUp className="w-3.5 h-3.5" />
              <span>Recolher código</span>
            </>
          ) : (
            <>
              <ChevronDown className="w-3.5 h-3.5" />
              <span>
                {lineCount > CODE_BLOCK_PREVIEW_LINES
                  ? `Expandir código (${lineCount} linhas)`
                  : 'Expandir código'}
              </span>
            </>
          )}
        </button>
      )}
    </NodeViewWrapper>
  );
};
