import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { splitDisplayName } from '@/services/displayName';

export interface ExpandableMetricsParams {
  headScrollWidth: number;
  headClientWidth: number;
  collapsedScrollWidth?: number;
  collapsedClientWidth?: number;
  collapsedHeight: number;
  expandedHeight: number;
}

export interface ExpandableMetrics {
  isTruncated: boolean;
  collapsedHeight: number;
  expandedHeight: number;
}

export function computeExpandableMetrics(
  params: ExpandableMetricsParams
): ExpandableMetrics {
  const {
    headScrollWidth,
    headClientWidth,
    collapsedScrollWidth = 0,
    collapsedClientWidth = 0,
    collapsedHeight,
    expandedHeight,
  } = params;
  const safeCollapsed = Math.ceil(collapsedHeight);
  const safeExpanded = Math.ceil(expandedHeight);

  if (safeCollapsed <= 0 || safeExpanded <= safeCollapsed) {
    return {
      isTruncated: false,
      collapsedHeight: safeCollapsed,
      expandedHeight: safeExpanded,
    };
  }

  const isHeadOverflowing = headScrollWidth > headClientWidth + 1;
  const isCollapsedOverflowing = collapsedScrollWidth > collapsedClientWidth + 1;

  return {
    isTruncated: isHeadOverflowing || isCollapsedOverflowing,
    collapsedHeight: safeCollapsed,
    expandedHeight: safeExpanded,
  };
}

interface MiddleEllipsisTextProps {
  text: string;
  className?: string;
  showTooltip?: boolean;
  expandOnHover?: boolean;
}

const INITIAL_METRICS: ExpandableMetrics = {
  isTruncated: false,
  collapsedHeight: 0,
  expandedHeight: 0,
};

export function MiddleEllipsisText({
  text,
  className = '',
  showTooltip = true,
  expandOnHover = true,
}: MiddleEllipsisTextProps) {
  const { head, tail } = splitDisplayName(text);
  const containerRef = useRef<HTMLSpanElement | null>(null);
  const headRef = useRef<HTMLSpanElement | null>(null);
  const collapsedRef = useRef<HTMLSpanElement | null>(null);
  const expandedRef = useRef<HTMLSpanElement | null>(null);
  const [metrics, setMetrics] = useState<ExpandableMetrics>(INITIAL_METRICS);

  const measure = useCallback(() => {
    const collapsedEl = collapsedRef.current;
    const expandedEl = expandedRef.current;
    if (!collapsedEl || !expandedEl) return;

    const headEl = headRef.current;
    const next = computeExpandableMetrics({
      headScrollWidth: headEl ? headEl.scrollWidth : 0,
      headClientWidth: headEl ? headEl.clientWidth : 0,
      collapsedScrollWidth: collapsedEl.scrollWidth,
      collapsedClientWidth: collapsedEl.clientWidth,
      collapsedHeight: collapsedEl.getBoundingClientRect().height || collapsedEl.offsetHeight,
      expandedHeight: expandedEl.scrollHeight,
    });

    setMetrics((prev) => {
      if (
        prev.isTruncated === next.isTruncated &&
        prev.collapsedHeight === next.collapsedHeight &&
        prev.expandedHeight === next.expandedHeight
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  useLayoutEffect(() => {
    if (!expandOnHover) return;
    measure();

    const containerEl = containerRef.current;
    if (!containerEl || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(containerEl);

    return () => {
      observer.disconnect();
    };
  }, [expandOnHover, text, measure]);

  if (!expandOnHover) {
    return (
      <span
        className={`inline-flex min-w-0 max-w-full whitespace-pre ${className}`}
        title={showTooltip ? text : undefined}
      >
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">{head}</span>
        {tail ? <span className="shrink-0 whitespace-pre">{tail}</span> : null}
      </span>
    );
  }

  return (
    <span
      ref={containerRef}
      data-truncated={metrics.isTruncated ? 'true' : 'false'}
      style={
        metrics.isTruncated
          ? ({
              '--me-collapsed-h': `${metrics.collapsedHeight}px`,
              '--me-expanded-h': `${metrics.expandedHeight}px`,
            } as React.CSSProperties)
          : undefined
      }
      className={`middle-ellipsis-expandable relative inline-block align-bottom min-w-0 max-w-full ${className}`}
      title={showTooltip ? text : undefined}
    >
      <span
        ref={collapsedRef}
        className="middle-ellipsis-collapsed inline-flex min-w-0 max-w-full whitespace-pre align-top"
      >
        <span ref={headRef} className="min-w-0 overflow-hidden text-ellipsis whitespace-pre">
          {head}
        </span>
        {tail ? <span className="shrink-0 whitespace-pre">{tail}</span> : null}
      </span>
      <span
        ref={expandedRef}
        aria-hidden="true"
        className="middle-ellipsis-expanded absolute top-0 left-0 right-0 whitespace-normal break-words pointer-events-none"
      >
        {text}
      </span>
    </span>
  );
}
