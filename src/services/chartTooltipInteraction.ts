interface TooltipSurface {
  element: HTMLElement;
  show: () => boolean;
  hide: () => void;
}

const surfaces = new Map<Element, TooltipSurface>();
let selectedChart: Element | undefined;
let activeSurface: TooltipSurface | undefined;

export function dismissChartTooltips(): boolean {
  const active = activeSurface;
  selectedChart = undefined;
  activeSurface = undefined;
  active?.hide();
  return Boolean(active);
}

export function refreshChartTooltip(chart: Element): void {
  if (chart !== selectedChart) return;
  const surface = surfaces.get(chart);
  if (!surface) return;
  if (surface.show()) activeSurface = surface;
  else dismissChartTooltips();
}

export function dismissChartTooltipFor(chart: Element): void {
  if (chart === selectedChart) dismissChartTooltips();
}

export function registerChartTooltip(chart: Element, surface: TooltipSurface): () => void {
  surfaces.set(chart, surface);
  refreshChartTooltip(chart);
  return () => {
    if (surfaces.get(chart) !== surface) return;
    surfaces.delete(chart);
    if (selectedChart === chart) dismissChartTooltips();
  };
}

/** Recharts supplies the datum. Only an explicit selection can show the surface. */
export function installChartTooltipInteraction(): () => void {
  function onClick(event: MouseEvent) {
    const chart = event.target instanceof Element ? event.target.closest('.recharts-wrapper') : null;
    if (!chart) {
      if (!(event.target instanceof Node) || !activeSurface?.element.contains(event.target)) dismissChartTooltips();
      return;
    }
    if (chart !== selectedChart) dismissChartTooltips();
    selectedChart = chart;
    refreshChartTooltip(chart);
  }

  function onPointerDown(event: PointerEvent) {
    if (!(event.target instanceof Node)) return;
    if (!selectedChart?.contains(event.target) && !activeSurface?.element.contains(event.target)) dismissChartTooltips();
  }

  function onScroll(event: Event) {
    if (event.target !== activeSurface?.element) dismissChartTooltips();
  }

  function onVisibilityChange() {
    if (document.hidden) dismissChartTooltips();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === 'Escape' && dismissChartTooltips()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  document.addEventListener('click', onClick, true);
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('scroll', onScroll, true);
  window.visualViewport?.addEventListener('scroll', onScroll);
  window.addEventListener('pagehide', dismissChartTooltips);
  window.addEventListener('blur', dismissChartTooltips);
  return () => {
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('scroll', onScroll, true);
    window.visualViewport?.removeEventListener('scroll', onScroll);
    window.removeEventListener('pagehide', dismissChartTooltips);
    window.removeEventListener('blur', dismissChartTooltips);
    dismissChartTooltips();
  };
}
