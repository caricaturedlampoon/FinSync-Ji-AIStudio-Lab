import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, Check, ChevronDown, Compass, Layers, Lock, Sparkles, X } from 'lucide-react';
import { ActiveTab } from '../../types';
import { useApp } from '../../context/AppContext';
import { useRegisterOverlay } from '../../navigation/NavigationContext';
import {
  FULL_TOUR_CHAPTERS,
  getStepsForTrack,
  LIVE_TOUR_TRACKS,
  LiveTourModalId,
  LiveTourStep,
  LiveTourTrackId,
} from '../../config/liveTourSteps';

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const VIEWPORT_MARGIN = 12;
const CARD_GAP = 14;
const CLEARANCE_BUFFER = 16;

function findScrollContainer(el: HTMLElement): HTMLElement | null {
  let node: HTMLElement | null = el.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight + 4
    ) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function isPinnedOrFixedElement(el: HTMLElement): boolean {
  let node: HTMLElement | null = el;
  while (node && node !== document.body) {
    const style = window.getComputedStyle(node);
    const pos = style.position;
    const overflowY = style.overflowY;
    const isScrollable =
      (overflowY === 'auto' || overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight + 4;

    if (pos === 'fixed' || pos === 'sticky') {
      if (isScrollable && node !== el) return false;
      return true;
    }
    if (isScrollable) {
      return false;
    }
    node = node.parentElement;
  }
  return false;
}

function scrollTargetForClearance(
  el: HTMLElement,
  preferPlacement: 'top' | 'bottom' | 'center' | undefined,
  requiredCardSpace: number
): boolean {
  if (isPinnedOrFixedElement(el)) return true;

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const raw = el.getBoundingClientRect();
  const scrollContainer = findScrollContainer(el);

  const containerRect = scrollContainer
    ? scrollContainer.getBoundingClientRect()
    : { top: 64, bottom: vh - 76, height: Math.max(200, vh - 140) };

  // If the modal/container is still mid slide-in animation off-screen, defer scrolling
  if (containerRect.top > vh * 0.55 || containerRect.bottom < vh * 0.25) {
    return false;
  }

  const spaceAbove = raw.top - VIEWPORT_MARGIN;
  const spaceBelow = vh - raw.bottom - VIEWPORT_MARGIN;
  const isClippedByContainer =
    raw.top < containerRect.top + 8 || raw.bottom > containerRect.bottom - 8;

  const hasClearanceOnPreferredSide =
    preferPlacement === 'top'
      ? spaceAbove >= requiredCardSpace
      : spaceBelow >= requiredCardSpace;
  const hasClearanceAnywhere =
    spaceAbove >= requiredCardSpace || spaceBelow >= requiredCardSpace;

  // Already cleanly visible inside container and has enough clearance without covering it
  if (!isClippedByContainer && (hasClearanceOnPreferredSide || (hasClearanceAnywhere && raw.height <= vh * 0.45))) {
    return true;
  }

  // Bias target toward the edge opposite where the tooltip wants to sit
  // so maximum unobstructed room opens up for the guidance card.
  const placeTargetNearBottom = preferPlacement === 'top';
  const targetOffsetInContainer = placeTargetNearBottom
    ? Math.max(12, containerRect.height - raw.height - CLEARANCE_BUFFER)
    : CLEARANCE_BUFFER;

  if (scrollContainer) {
    const delta = raw.top - (containerRect.top + targetOffsetInContainer);
    if (Math.abs(delta) > 4) {
      scrollContainer.scrollBy({ top: delta, behavior: 'smooth' });
    }
  } else {
    const desiredViewportTop = placeTargetNearBottom
      ? Math.max(72, vh - 88 - raw.height - CLEARANCE_BUFFER)
      : 78;
    const delta = raw.top - desiredViewportTop;
    if (Math.abs(delta) > 4) {
      window.scrollBy({ top: delta, behavior: 'smooth' });
    }
  }

  // Fallback horizontal alignment if needed on narrow viewports
  if (raw.left < 4 || raw.right > vw - 4) {
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }
  return true;
}

interface CardPlacementResult {
  top: number;
  left: number;
  visibleSpotlight: SpotlightRect | null;
}

function computeNonOverlappingPlacement(
  spotlight: SpotlightRect | null,
  viewport: { width: number; height: number },
  cardWidth: number,
  cardHeight: number,
  preferPlacement: 'top' | 'bottom' | 'center' | undefined,
  isStepLocked: boolean
): CardPlacementResult {
  const vw = viewport.width;
  const vh = viewport.height;

  if (!spotlight || isStepLocked || preferPlacement === 'center') {
    return {
      left: Math.max(VIEWPORT_MARGIN, (vw - cardWidth) / 2),
      top: Math.max(VIEWPORT_MARGIN, Math.min(vh - cardHeight - VIEWPORT_MARGIN, (vh - cardHeight) / 2)),
      visibleSpotlight: spotlight,
    };
  }

  const spotlightBottom = spotlight.top + spotlight.height;
  const spotlightRight = spotlight.left + spotlight.width;
  const spotlightCenterX = spotlight.left + spotlight.width / 2;
  const centeredLeft = Math.max(
    VIEWPORT_MARGIN,
    Math.min(spotlightCenterX - cardWidth / 2, vw - cardWidth - VIEWPORT_MARGIN)
  );

  const spaceAbove = spotlight.top - VIEWPORT_MARGIN;
  const spaceBelow = vh - spotlightBottom - VIEWPORT_MARGIN;
  const neededVertical = cardHeight + CARD_GAP;

  const fitsAbove = spaceAbove >= neededVertical;
  const fitsBelow = spaceBelow >= neededVertical;

  // 1. Preferred vertical slot with zero overlap
  if (preferPlacement === 'top' && fitsAbove) {
    return {
      top: spotlight.top - CARD_GAP - cardHeight,
      left: centeredLeft,
      visibleSpotlight: spotlight,
    };
  }
  if (preferPlacement !== 'top' && fitsBelow) {
    return {
      top: spotlightBottom + CARD_GAP,
      left: centeredLeft,
      visibleSpotlight: spotlight,
    };
  }

  // 2. Opposite vertical slot with zero overlap
  if (fitsBelow) {
    return {
      top: spotlightBottom + CARD_GAP,
      left: centeredLeft,
      visibleSpotlight: spotlight,
    };
  }
  if (fitsAbove) {
    return {
      top: spotlight.top - CARD_GAP - cardHeight,
      left: centeredLeft,
      visibleSpotlight: spotlight,
    };
  }

  // 3. Horizontal placement (Right / Left) with zero overlap on wider viewports
  if (vw >= 640) {
    const spaceRight = vw - spotlightRight - VIEWPORT_MARGIN;
    const spaceLeft = spotlight.left - VIEWPORT_MARGIN;
    const neededHorizontal = cardWidth + CARD_GAP;
    const alignedTop = Math.max(
      VIEWPORT_MARGIN,
      Math.min(
        spotlight.top + spotlight.height / 2 - cardHeight / 2,
        vh - cardHeight - VIEWPORT_MARGIN
      )
    );

    if (spaceRight >= neededHorizontal) {
      return {
        top: alignedTop,
        left: spotlightRight + CARD_GAP,
        visibleSpotlight: spotlight,
      };
    }
    if (spaceLeft >= neededHorizontal) {
      return {
        top: alignedTop,
        left: spotlight.left - CARD_GAP - cardWidth,
        visibleSpotlight: spotlight,
      };
    }
  }

  // 4. Strict non-overlap fallback when a large container spans most of viewport height:
  // Dock the card to the edge with MORE clearance and clip the spotlight cutout so the
  // guidance card never covers the highlighted region.
  const dockAtBottom = spaceBelow >= spaceAbove;
  if (dockAtBottom) {
    const cardTop = Math.max(VIEWPORT_MARGIN, vh - cardHeight - VIEWPORT_MARGIN);
    const maxAllowedSpotlightBottom = cardTop - CARD_GAP;
    const clippedHeight = Math.max(44, Math.min(spotlight.height, maxAllowedSpotlightBottom - spotlight.top));
    const clippedTop = Math.min(spotlight.top, maxAllowedSpotlightBottom - clippedHeight);
    return {
      top: cardTop,
      left: centeredLeft,
      visibleSpotlight: {
        ...spotlight,
        top: Math.max(4, clippedTop),
        height: clippedHeight,
      },
    };
  } else {
    const cardTop = VIEWPORT_MARGIN;
    const minAllowedSpotlightTop = cardTop + cardHeight + CARD_GAP;
    const newTop = Math.max(spotlight.top, minAllowedSpotlightTop);
    const clippedHeight = Math.max(44, spotlightBottom - newTop);
    return {
      top: cardTop,
      left: centeredLeft,
      visibleSpotlight: {
        ...spotlight,
        top: Math.min(newTop, vh - 52),
        height: Math.min(clippedHeight, Math.max(44, vh - newTop - 4)),
      },
    };
  }
}

export const LiveAppTourOverlay: React.FC = () => {
  const {
    liveTourState,
    startLiveTour,
    nextLiveTourStep,
    prevLiveTourStep,
    goToLiveTourStep,
    stopLiveTour,
    setActiveTab,
    setSelectedAccountId,
    setSelectedHoldingId,
    setDrilldownCategory,
    setSelectedDebtId,
    setSelectedGroupId,
    closeTransactionModal,
    openTransactionModal,
    setIsSettingsModalOpen,
    openSettingsTab,
    setIsCustomizeModalOpen,
    setSettingsTargetSection,
    setIsTradeModalOpen,
    openTradeModal,
    setIsInvestmentCSVModalOpen,
    setIsProfileHubOpen,
    setIsExtendedToolsOpen,
    setIsSearchModalOpen,
    isFeatureUnlocked,
  } = useApp();

  const steps: LiveTourStep[] = useMemo(() => {
    if (!liveTourState) return [];
    return getStepsForTrack(liveTourState.trackId);
  }, [liveTourState]);

  const currentStep = liveTourState ? steps[liveTourState.stepIndex] : undefined;
  const isStepLocked = Boolean(
    currentStep?.requiredFeature && !isFeatureUnlocked(currentStep.requiredFeature)
  );

  const [spotlightRect, setSpotlightRect] = useState<SpotlightRect | null>(null);
  const [isStepSettling, setIsStepSettling] = useState<boolean>(false);
  const [transitionMode, setTransitionMode] = useState<'step' | 'track'>('step');
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 390,
    height: typeof window !== 'undefined' ? window.innerHeight : 844,
  }));
  const cardRef = useRef<HTMLDivElement>(null);
  const [cardSize, setCardSize] = useState<{ width: number; height: number }>({
    width: 344,
    height: 224,
  });
  const [isChaptersOpen, setIsChaptersOpen] = useState(false);
  const hasScrolledStepRef = useRef<string | null>(null);
  const openedModalByTourRef = useRef<LiveTourModalId>(null);
  const prevStepScreenRef = useRef<{ tab: ActiveTab; modal: LiveTourModalId } | null>(null);
  const transitionTimerRef = useRef<number | null>(null);

  const prefersReducedMotion = useMemo(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }, []);

  const handleExitTour = () => {
    const opened = openedModalByTourRef.current;
    if (opened === 'transaction') {
      const amtInput = document.querySelector('[data-tour="tx-amount-input"] input') as HTMLInputElement | null;
      if (!amtInput || !amtInput.value.trim()) {
        closeTransactionModal();
      }
    } else if (opened === 'profile_hub') {
      setIsProfileHubOpen(false);
    } else if (opened === 'settings') {
      setIsSettingsModalOpen(false);
    } else if (opened === 'customize') {
      setIsCustomizeModalOpen(false);
    } else if (opened === 'trade') {
      setIsTradeModalOpen(false);
    } else if (opened === 'investment_csv') {
      setIsInvestmentCSVModalOpen(false);
    }
    openedModalByTourRef.current = null;
    prevStepScreenRef.current = null;
    setIsChaptersOpen(false);
    stopLiveTour();
  };

  useRegisterOverlay(Boolean(liveTourState), 'live_app_tour', 'Live App Tour', handleExitTour);

  // Orchestrate real app navigation & modals whenever step changes
  useEffect(() => {
    if (!liveTourState || !currentStep) {
      prevStepScreenRef.current = null;
      setIsStepSettling(false);
      return;
    }

    hasScrolledStepRef.current = null;
    setIsChaptersOpen(false);

    const targetModal: LiveTourModalId = isStepLocked ? null : currentStep.modal ?? null;
    const prevScreen = prevStepScreenRef.current;
    const isSameScreen =
      Boolean(prevScreen) &&
      prevScreen?.tab === currentStep.tab &&
      prevScreen?.modal === targetModal &&
      !isStepLocked;

    prevStepScreenRef.current = { tab: currentStep.tab, modal: targetModal };

    // Only enter settling fade when switching tab/modal; on the same screen keep spotlight alive to glide smoothly
    if (!isSameScreen && !isStepLocked) {
      setIsStepSettling(true);
    } else {
      setIsStepSettling(false);
    }

    setTransitionMode('step');
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
    }
    transitionTimerRef.current = window.setTimeout(() => {
      setTransitionMode('track');
    }, 320);

    setIsExtendedToolsOpen(false);
    setIsSearchModalOpen(false);

    setSelectedAccountId(null);
    setSelectedHoldingId(null);
    setDrilldownCategory(null);
    setSelectedDebtId(null);
    setSelectedGroupId(null);

    if (targetModal !== 'transaction') closeTransactionModal();
    if (targetModal !== 'profile_hub') setIsProfileHubOpen(false);
    if (targetModal !== 'settings') setIsSettingsModalOpen(false);
    if (targetModal !== 'customize') setIsCustomizeModalOpen(false);
    if (targetModal !== 'trade') setIsTradeModalOpen(false);
    if (targetModal !== 'investment_csv') setIsInvestmentCSVModalOpen(false);

    if (isStepLocked) {
      openedModalByTourRef.current = null;
      setSpotlightRect(null);
      return;
    }

    setActiveTab(currentStep.tab);
    openedModalByTourRef.current = targetModal;

    if (targetModal === 'transaction') {
      openTransactionModal('expense');
    } else if (targetModal === 'profile_hub') {
      setIsProfileHubOpen(true);
    } else if (targetModal === 'settings') {
      openSettingsTab(currentStep.settingsSection || 'all');
    } else if (targetModal === 'customize') {
      setSettingsTargetSection(currentStep.customizeSection || 'navigation');
      setIsCustomizeModalOpen(true);
    } else if (targetModal === 'trade') {
      openTradeModal('stock');
    } else if (targetModal === 'investment_csv') {
      setIsInvestmentCSVModalOpen(true);
    }
  }, [
    liveTourState?.trackId,
    liveTourState?.stepIndex,
    currentStep?.id,
    isStepLocked,
  ]);

  // Cleanup transition timer on unmount
  useEffect(() => {
    return () => {
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
      }
    };
  }, []);

  // Measure target bounding rect with stability detection so modals/tabs settle cleanly without jumping
  useEffect(() => {
    if (!liveTourState || !currentStep || isStepLocked) {
      setSpotlightRect(null);
      setIsStepSettling(false);
      return;
    }

    let rafId = 0;
    let settleRafId = 0;
    let resizeObs: ResizeObserver | null = null;
    let observedEl: HTMLElement | null = null;
    let lastCandidateRect: DOMRect | null = null;
    let stableFrames = 0;
    let hasCommittedStep = false;
    const stepEnteredAt = performance.now();

    const padding = currentStep.padding ?? 8;

    const commitRect = (el: HTMLElement, raw: DOMRect) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setViewport((prev) => (prev.width === vw && prev.height === vh ? prev : { width: vw, height: vh }));

      if (observedEl !== el && typeof ResizeObserver !== 'undefined') {
        resizeObs?.disconnect();
        observedEl = el;
        resizeObs = new ResizeObserver(() => scheduleTrackMeasure());
        resizeObs.observe(el);
      }

      if (hasScrolledStepRef.current !== currentStep.id) {
        const measuredCardHeight = cardRef.current?.offsetHeight || cardSize.height || 230;
        const settled = scrollTargetForClearance(
          el,
          currentStep.preferPlacement,
          measuredCardHeight + CARD_GAP + 14
        );
        if (settled) {
          hasScrolledStepRef.current = currentStep.id;
        }
      }

      const freshRaw = el.getBoundingClientRect();
      const clampedLeft = Math.max(4, freshRaw.left - padding);
      const clampedTop = Math.max(4, freshRaw.top - padding);
      const maxWidth = Math.max(24, vw - clampedLeft - 4);
      const maxHeight = Math.max(24, vh - clampedTop - 4);

      const nextRect: SpotlightRect = {
        top: clampedTop,
        left: clampedLeft,
        width: Math.min(freshRaw.width + padding * 2, maxWidth),
        height: Math.min(freshRaw.height + padding * 2, maxHeight),
      };

      setSpotlightRect((prev) => {
        if (
          prev &&
          Math.abs(prev.top - nextRect.top) < 1 &&
          Math.abs(prev.left - nextRect.left) < 1 &&
          Math.abs(prev.width - nextRect.width) < 1 &&
          Math.abs(prev.height - nextRect.height) < 1
        ) {
          return prev;
        }
        return nextRect;
      });

      if (!hasCommittedStep) {
        hasCommittedStep = true;
        setIsStepSettling(false);
      }
    };

    const waitForSettledTarget = () => {
      const el = document.querySelector(currentStep.targetSelector) as HTMLElement | null;
      const elapsed = performance.now() - stepEnteredAt;

      if (!el) {
        if (elapsed < 450) {
          settleRafId = requestAnimationFrame(waitForSettledTarget);
        } else {
          setSpotlightRect(null);
          setIsStepSettling(false);
        }
        return;
      }

      const raw = el.getBoundingClientRect();
      if (raw.width === 0 && raw.height === 0) {
        if (elapsed < 450) {
          settleRafId = requestAnimationFrame(waitForSettledTarget);
        } else {
          setSpotlightRect(null);
          setIsStepSettling(false);
        }
        return;
      }

      if (
        lastCandidateRect &&
        Math.abs(raw.top - lastCandidateRect.top) < 1 &&
        Math.abs(raw.left - lastCandidateRect.left) < 1 &&
        Math.abs(raw.width - lastCandidateRect.width) < 1 &&
        Math.abs(raw.height - lastCandidateRect.height) < 1
      ) {
        stableFrames += 1;
      } else {
        stableFrames = 0;
      }
      lastCandidateRect = raw;

      // Require 2 stable frames (or 260ms max) so sliding modals finish before revealing card
      if (stableFrames >= 1 || elapsed >= 260) {
        commitRect(el, raw);
      } else {
        settleRafId = requestAnimationFrame(waitForSettledTarget);
      }
    };

    const trackLiveRect = () => {
      const el = document.querySelector(currentStep.targetSelector) as HTMLElement | null;
      if (!el) return;
      const raw = el.getBoundingClientRect();
      if (raw.width === 0 && raw.height === 0) return;
      commitRect(el, raw);
    };

    const scheduleTrackMeasure = () => {
      if (!hasCommittedStep) return;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(trackLiveRect);
    };

    const handleScrollTrack = () => {
      if (!hasCommittedStep) return;
      setTransitionMode('track');
      scheduleTrackMeasure();
    };

    settleRafId = requestAnimationFrame(waitForSettledTarget);

    window.addEventListener('resize', scheduleTrackMeasure);
    window.addEventListener('scroll', handleScrollTrack, true);

    return () => {
      cancelAnimationFrame(rafId);
      cancelAnimationFrame(settleRafId);
      window.removeEventListener('resize', scheduleTrackMeasure);
      window.removeEventListener('scroll', handleScrollTrack, true);
      resizeObs?.disconnect();
    };
  }, [liveTourState?.trackId, liveTourState?.stepIndex, currentStep?.id, isStepLocked]);

  // Allow tapping the highlighted target directly on steps marked advanceOnTargetClick (e.g. '+' FAB)
  useEffect(() => {
    if (!liveTourState || !currentStep?.advanceOnTargetClick || isStepLocked) return;

    const handleTargetClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest(currentStep.targetSelector)) {
        window.setTimeout(() => {
          nextLiveTourStep();
        }, 40);
      }
    };

    document.addEventListener('click', handleTargetClick, true);
    return () => document.removeEventListener('click', handleTargetClick, true);
  }, [liveTourState, currentStep?.id, currentStep?.advanceOnTargetClick, currentStep?.targetSelector, isStepLocked, nextLiveTourStep]);

  // Keyboard shortcuts for tour navigation
  useEffect(() => {
    if (!liveTourState) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (isChaptersOpen) {
          setIsChaptersOpen(false);
        } else {
          handleExitTour();
        }
        return;
      }
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (liveTourState.stepIndex + 1 >= steps.length) {
          handleExitTour();
        } else {
          nextLiveTourStep();
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        prevLiveTourStep();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [liveTourState, steps.length, nextLiveTourStep, prevLiveTourStep, isChaptersOpen]);

  // Synchronously measure actual card dimensions + observe dynamic resizes (without spotlightRect feedback loop)
  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCardSize((prev) =>
          Math.abs(prev.width - rect.width) < 1 && Math.abs(prev.height - rect.height) < 1
            ? prev
            : { width: rect.width, height: rect.height }
        );
      }
    };

    updateSize();

    if (typeof ResizeObserver !== 'undefined') {
      const obs = new ResizeObserver(updateSize);
      obs.observe(el);
      return () => obs.disconnect();
    }
  }, [
    liveTourState?.stepIndex,
    liveTourState?.trackId,
    isStepLocked,
    isChaptersOpen,
    viewport.width,
    viewport.height,
  ]);

  if (!liveTourState || !currentStep || typeof document === 'undefined' || !document.body) {
    return null;
  }

  const isCombinedFullTour = liveTourState.trackId === 'full';
  const stepIndex = liveTourState.stepIndex;
  const totalSteps = steps.length;
  const isFirstStep = stepIndex === 0;
  const isLastStep = stepIndex === totalSteps - 1;

  // For Combined Full Tour, determine active Feature Chapter & step slice inside that chapter
  const activeChapterIdx = isCombinedFullTour
    ? Math.max(
        0,
        FULL_TOUR_CHAPTERS.findIndex(
          (ch) => stepIndex >= ch.startIndex && stepIndex <= ch.endIndex
        )
      )
    : -1;
  const activeChapter = isCombinedFullTour ? FULL_TOUR_CHAPTERS[activeChapterIdx] : null;
  const activeFeatureMeta = LIVE_TOUR_TRACKS.find((t) => t.id === currentStep.track);

  const chapterSteps = isCombinedFullTour && activeChapter
    ? steps.slice(activeChapter.startIndex, activeChapter.endIndex + 1)
    : steps;
  const localStepIndex = isCombinedFullTour && activeChapter
    ? stepIndex - activeChapter.startIndex
    : stepIndex;
  const localTotalSteps = chapterSteps.length;

  // Compute strict non-overlapping placement
  const cardWidth = Math.min(368, viewport.width - VIEWPORT_MARGIN * 2);
  const measuredHeight = Math.min(
    cardSize.height || 224,
    viewport.height - VIEWPORT_MARGIN * 2
  );
  const placement = computeNonOverlappingPlacement(
    spotlightRect,
    viewport,
    cardWidth,
    measuredHeight,
    currentStep.preferPlacement,
    isStepLocked
  );
  const displaySpotlight = placement.visibleSpotlight;

  const hasActiveSpotlight = Boolean(displaySpotlight && !isStepLocked && !isStepSettling);

  const glideTiming = prefersReducedMotion
    ? 'none'
    : transitionMode === 'step'
    ? 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), width 260ms cubic-bezier(0.22, 1, 0.36, 1), height 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out'
    : 'transform 60ms linear, width 60ms linear, height 60ms linear, opacity 180ms ease-out';

  const cardTiming = prefersReducedMotion
    ? 'none'
    : transitionMode === 'step'
    ? 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 180ms ease-out'
    : 'transform 60ms linear, opacity 180ms ease-out';

  const handleSelectTrackOrChapter = (targetTrackId: LiveTourTrackId, chapterStartIdx?: number) => {
    setIsChaptersOpen(false);
    if (isCombinedFullTour && typeof chapterStartIdx === 'number') {
      goToLiveTourStep(chapterStartIdx);
    } else {
      startLiveTour(targetTrackId, 0);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[950] pointer-events-none select-none"
      role="dialog"
      aria-modal="false"
      aria-label={`Live Tour Step ${localStepIndex + 1} of ${localTotalSteps}: ${currentStep.title}`}
    >
      {/* Unified GPU-Composited Spotlight Cutout + Emerald Highlight Ring OR Full Settling/Locked Backdrop */}
      {hasActiveSpotlight && displaySpotlight ? (
        <>
          {/* Four Click-Blocking Strips Outside Spotlight Cutout */}
          <div
            className="fixed left-0 right-0 top-0 pointer-events-auto"
            style={{ height: Math.max(0, displaySpotlight.top) }}
          />
          <div
            className="fixed left-0 right-0 bottom-0 pointer-events-auto"
            style={{ top: Math.max(0, displaySpotlight.top + displaySpotlight.height) }}
          />
          <div
            className="fixed left-0 pointer-events-auto"
            style={{
              top: displaySpotlight.top,
              height: displaySpotlight.height,
              width: Math.max(0, displaySpotlight.left),
            }}
          />
          <div
            className="fixed right-0 pointer-events-auto"
            style={{
              top: displaySpotlight.top,
              height: displaySpotlight.height,
              left: displaySpotlight.left + displaySpotlight.width,
            }}
          />

          {/* Single GPU-Accelerated Layer for Cutout Backdrop + Highlight Border (Zero Sync Lag) */}
          <div
            className="fixed top-0 left-0 pointer-events-none rounded-2xl border-2 border-emerald-400"
            style={{
              width: `${Math.round(displaySpotlight.width)}px`,
              height: `${Math.round(displaySpotlight.height)}px`,
              transform: `translate3d(${Math.round(displaySpotlight.left)}px, ${Math.round(displaySpotlight.top)}px, 0)`,
              willChange: 'transform, width, height',
              transition: glideTiming,
              boxShadow:
                '0 0 0 9999px rgba(2, 6, 23, 0.72), 0 0 0 4px rgba(16, 185, 129, 0.24), 0 12px 32px rgba(0, 0, 0, 0.35)',
            }}
          />
        </>
      ) : (
        <div
          className="fixed inset-0 pointer-events-auto"
          style={{ backgroundColor: 'rgba(2, 6, 23, 0.72)' }}
        />
      )}

      {/* Floating Coach-Mark Tooltip Card (GPU translate3d Glide + Clean Fade When Settling New Screen) */}
      <div
        ref={cardRef}
        className="fixed top-0 left-0 z-[960] pointer-events-auto rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl p-3.5 sm:p-4 text-slate-900 dark:text-white flex flex-col max-h-[calc(100dvh-24px)]"
        style={{
          width: `${Math.round(cardWidth)}px`,
          transform: `translate3d(${Math.round(placement.left)}px, ${Math.round(placement.top)}px, 0)`,
          opacity: isStepSettling ? 0 : 1,
          willChange: 'transform, opacity',
          transition: cardTiming,
        }}
      >
        {/* Top Row: Feature Track Context + Chapter/Feature Switcher + Exit */}
        <div className="flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 min-w-0 text-[11px] font-semibold">
            <span className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span>
                {isCombinedFullTour && activeChapter
                  ? `Feature ${activeChapterIdx + 1}/${FULL_TOUR_CHAPTERS.length}`
                  : `Step ${localStepIndex + 1}/${localTotalSteps}`}
              </span>
            </span>
            <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
              ·
            </span>
            <span className="text-slate-600 dark:text-slate-300 truncate">
              {activeFeatureMeta?.title || currentStep.category}
            </span>
            {isCombinedFullTour && (
              <>
                <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-slate-400 dark:text-slate-500 tabular-nums shrink-0">
                  {localStepIndex + 1}/{localTotalSteps}
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1 shrink-0 -mr-1 -mt-1">
            <button
              type="button"
              onClick={() => setIsChaptersOpen((v) => !v)}
              aria-expanded={isChaptersOpen}
              aria-label={isCombinedFullTour ? 'Switch feature chapter' : 'Switch feature tour'}
              className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer transition-colors ${
                isChaptersOpen
                  ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Layers className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden xs:inline">{isCombinedFullTour ? 'Features' : 'Switch'}</span>
              <ChevronDown
                className={`w-3 h-3 transition-transform ${isChaptersOpen ? 'rotate-180' : ''}`}
              />
            </button>

            <button
              type="button"
              onClick={handleExitTour}
              aria-label="End live tour"
              className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Inline Feature / Chapter Switcher Drawer */}
        {isChaptersOpen ? (
          <div className="mt-2.5 overflow-y-auto max-h-[220px] pr-0.5 space-y-1">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 pb-1">
              {isCombinedFullTour
                ? 'Jump to any feature inside Full App Tour:'
                : 'Switch to another Feature Tour or Full Tour:'}
            </div>
            {FULL_TOUR_CHAPTERS.map((chapter, idx) => {
              const isActiveChapter = chapter.trackId === currentStep.track;
              return (
                <button
                  key={chapter.trackId}
                  type="button"
                  onClick={() => handleSelectTrackOrChapter(chapter.trackId, chapter.startIndex)}
                  className={`w-full min-h-[36px] px-2.5 py-1.5 rounded-xl text-left text-xs flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                    isActiveChapter
                      ? 'bg-emerald-600 text-white font-bold'
                      : 'bg-slate-50 dark:bg-slate-800/70 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 font-medium'
                  }`}
                >
                  <span className="truncate">
                    <span className="tabular-nums opacity-75 mr-1.5">
                      {String(idx + 1).padStart(2, '0')}.
                    </span>
                    {chapter.title}
                  </span>
                  <span
                    className={`text-[10px] tabular-nums shrink-0 ${
                      isActiveChapter ? 'text-emerald-100' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  >
                    {chapter.stepCount} steps
                  </span>
                </button>
              );
            })}
            {!isCombinedFullTour && (
              <button
                type="button"
                onClick={() => handleSelectTrackOrChapter('full')}
                className="w-full min-h-[38px] mt-1 px-2.5 py-1.5 rounded-xl bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-bold flex items-center justify-between gap-2 cursor-pointer"
              >
                <span className="flex items-center gap-1.5">
                  <Compass className="w-3.5 h-3.5 shrink-0" />
                  <span>Combined Full App Tour</span>
                </span>
                <span className="text-[10px] tabular-nums opacity-80">
                  {ALL_LIVE_TOUR_STEPS_COUNT} steps
                </span>
              </button>
            )}
          </div>
        ) : (
          <div className="mt-2 space-y-1.5 overflow-y-auto min-h-0">
            <h3 className="text-sm sm:text-[15px] font-extrabold text-slate-900 dark:text-white leading-snug">
              {currentStep.title}
            </h3>
            {isStepLocked ? (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2 leading-relaxed">
                <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  This module is currently locked under Settings → Feature Lock. Unlock it anytime to inspect this screen live, or tap Next to skip ahead.
                </span>
              </div>
            ) : (
              <p className="text-xs sm:text-[13px] text-slate-600 dark:text-slate-300 leading-relaxed">
                {currentStep.description}
              </p>
            )}
            {!isStepLocked && currentStep.tip && (
              <p className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200/70 dark:border-emerald-800/60 rounded-xl px-2.5 py-1.5 leading-relaxed">
                {currentStep.tip}
              </p>
            )}
          </div>
        )}

        {/* Feature-Scoped Clickable Step Segments */}
        {localTotalSteps > 1 && (
          <div className="mt-3 flex items-center gap-1 shrink-0">
            {chapterSteps.map((s, idx) => {
              const targetIdx = isCombinedFullTour && activeChapter
                ? activeChapter.startIndex + idx
                : idx;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => goToLiveTourStep(targetIdx)}
                  aria-label={`Jump to step ${idx + 1}: ${s.title}`}
                  className={`h-1.5 flex-1 rounded-full transition-all cursor-pointer ${
                    idx === localStepIndex
                      ? 'bg-emerald-600 dark:bg-emerald-400'
                      : idx < localStepIndex
                      ? 'bg-emerald-300 dark:bg-emerald-700'
                      : 'bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600'
                  }`}
                />
              );
            })}
          </div>
        )}

        {/* Controls: End Tour + Back / Next or Done */}
        <div className="mt-3 flex items-center justify-between gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExitTour}
            className="min-h-[40px] px-2.5 py-1.5 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            End Tour
          </button>

          <div className="flex items-center gap-2 shrink-0">
            {!isFirstStep && (
              <button
                type="button"
                onClick={prevLiveTourStep}
                className="min-h-[40px] px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                <span>Back</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => (isLastStep ? handleExitTour() : nextLiveTourStep())}
              className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer shadow-sm transition-colors"
            >
              <span>{isLastStep ? 'Done' : 'Next'}</span>
              {isLastStep ? (
                <Check className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ArrowRight className="w-3.5 h-3.5 shrink-0" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

const ALL_LIVE_TOUR_STEPS_COUNT = FULL_TOUR_CHAPTERS.reduce((sum, c) => sum + c.stepCount, 0);
