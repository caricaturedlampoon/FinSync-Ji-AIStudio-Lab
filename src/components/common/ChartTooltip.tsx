import React, { useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { DefaultTooltipContent, type TooltipProps } from 'recharts';
import { formatINR } from '../../utils/formatters';
import { dismissChartTooltipFor, refreshChartTooltip, registerChartTooltip } from '../../services/chartTooltipInteraction';

const GUTTER = 8;
const MAX_WIDTH = 280;

// The Recharts box is only a data source. The visible surface is rendered in the body.
export const chartTooltipWrapperStyle: React.CSSProperties = { display: 'none' };
export const chartAxisTick = { fill: 'currentColor' };
export const chartTouchStyle: React.CSSProperties = { touchAction: 'pan-y pinch-zoom' };

export function placeChartTooltip(anchor: number, size: number, start: number, end: number) {
  const after = anchor + GUTTER;
  const before = anchor - GUTTER - size;
  const preferred = after + size <= end ? after : before;
  return Math.max(start, Math.min(preferred, end - size));
}

export function ChartTooltipSurface({ coordinate, children }: {
  coordinate: TooltipProps<number, string>['coordinate'];
  children: React.ReactNode;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const position = useRef(coordinate);

  useLayoutEffect(() => {
    const anchor = marker.current;
    const chart = anchor?.closest('.recharts-wrapper');
    const panel = surface.current;
    if (!anchor || !chart || !panel) return;
    const viewport = window.visualViewport;
    const refresh = () => refreshChartTooltip(chart);
    const unregister = registerChartTooltip(chart, {
      element: panel,
      hide: () => { panel.style.visibility = 'hidden'; },
      show: () => {
        const { x, y } = position.current ?? {};
        const rect = chart.getBoundingClientRect();
        const viewportLeft = viewport?.offsetLeft ?? 0;
        const viewportTop = viewport?.offsetTop ?? 0;
        const layoutWidth = document.documentElement.clientWidth;
        const layoutHeight = document.documentElement.clientHeight;
        const viewportRight = viewportLeft + (viewport?.width ?? layoutWidth);
        const viewportBottom = viewportTop + (viewport?.height ?? layoutHeight);
        if (x == null || y == null || !rect.width || !rect.height || rect.right <= viewportLeft
          || rect.left >= viewportRight || rect.bottom <= viewportTop || rect.top >= viewportBottom) return false;

        const inset = window.getComputedStyle(anchor);
        const left = Math.max(viewportLeft, parseFloat(inset.paddingLeft) || 0) + GUTTER;
        const top = Math.max(viewportTop, parseFloat(inset.paddingTop) || 0) + GUTTER;
        const right = Math.min(viewportRight, layoutWidth - (parseFloat(inset.paddingRight) || 0)) - GUTTER;
        const bottom = Math.min(viewportBottom, layoutHeight - (parseFloat(inset.paddingBottom) || 0)) - GUTTER;
        if (right <= left || bottom <= top) return false;

        panel.style.width = `${Math.min(MAX_WIDTH, right - left)}px`;
        panel.style.maxHeight = `${bottom - top}px`;
        const { width, height } = panel.getBoundingClientRect();
        panel.style.pointerEvents = panel.scrollHeight > panel.clientHeight ? 'auto' : 'none';
        panel.style.left = `${placeChartTooltip(rect.left + x, width, left, right)}px`;
        panel.style.top = `${placeChartTooltip(rect.top + y, height, top, bottom)}px`;
        panel.style.visibility = 'visible';
        return true;
      },
    });
    const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(refresh);
    const intersection = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) refresh();
      else dismissChartTooltipFor(chart);
    });
    resize?.observe(chart);
    resize?.observe(panel);
    intersection?.observe(chart);
    window.addEventListener('resize', refresh);
    viewport?.addEventListener('resize', refresh);
    return () => {
      unregister();
      resize?.disconnect();
      intersection?.disconnect();
      window.removeEventListener('resize', refresh);
      viewport?.removeEventListener('resize', refresh);
    };
  }, []);

  useLayoutEffect(() => {
    position.current = coordinate;
    const chart = marker.current?.closest('.recharts-wrapper');
    if (chart) refreshChartTooltip(chart);
  }, [coordinate]);

  return (
    <>
      <span ref={marker} hidden style={{
        padding: 'var(--safe-area-top, 0px) var(--safe-area-right, 0px) var(--safe-area-bottom, 0px) var(--safe-area-left, 0px)',
      }} />
      {createPortal(
        <div
          ref={surface}
          data-chart-tooltip=""
          className="fixed z-[60] box-border overflow-y-auto overscroll-contain rounded-xl border border-slate-300 bg-white p-2.5 text-xs text-slate-900 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          style={{ top: 0, left: 0, visibility: 'hidden', overflowWrap: 'anywhere' }}
        >
          {children}
        </div>,
        document.body
      )}
    </>
  );
}

export function CurrencyChartTooltip(props: TooltipProps<number, string> & { heading?: string }) {
  if (!props.active || !props.payload?.length) return null;
  return (
    <ChartTooltipSurface coordinate={props.coordinate}>
      <DefaultTooltipContent
        {...props}
        contentStyle={{ margin: 0, padding: 0, background: 'transparent', border: 0, whiteSpace: 'normal' }}
        labelStyle={{ fontWeight: 700 }}
        itemStyle={{ color: 'inherit', paddingBlock: 2 }}
        formatter={(value, name) => [formatINR(value), props.heading ?? name]}
      />
    </ChartTooltipSurface>
  );
}
