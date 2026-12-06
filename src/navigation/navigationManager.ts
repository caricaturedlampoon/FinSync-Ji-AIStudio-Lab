/**
 * FinSync 3-Tier Hardware Back-Button & Dynamic Navigation Stack Manager
 * With Centralized Non-Destructive Scroll Position Preservation & Restoration Engine.
 * 
 * Strict 3-Tier Priority Sequence:
 * TIER 1: If any dropdown, date picker, bottom sheet, or modal is open, dismiss it first.
 * TIER 2: If the user is on a nested sub-screen (passbook, holding detail, group details, category drilldown, settings section), pop the sub-screen.
 * TIER 2 (Breadcrumbs): If on a non-root tab, pop the tab history back to the previous screen from which the user navigated.
 * TIER 3: If on the root view (home), implement the standard Android 2-second timeout pattern:
 *         - First press displays a non-blocking toast: "Press back again to exit FinSync"
 *         - Second press minimizes/exits the application.
 */

import { ActiveTab } from '../types';
import { capacitorLifecycle } from '../services/capacitorLifecycle';
import { dismissChartTooltips } from '../services/chartTooltipInteraction';
import { keyboardManager } from '../services/keyboardManager';

export type NavigationScreen = ActiveTab | 'tools';

export interface OverlayEntry {
  canDismiss?: () => boolean;
  id: string;
  name: string;
  dismiss: () => void;
  timestamp: number;
  token?: symbol;
}

export interface SubscreenEntry {
  id: string;
  name: string;
  pop: () => void;
  scrollX: number;
  scrollY: number;
  containerSelector?: string;
  containerScrollTop?: number;
  parentScreenKey?: string;
  anchorSelector?: string;
  popped?: boolean;
  timestamp: number;
}

export interface ScreenHistoryEntry {
  screen: NavigationScreen;
  scrollX: number;
  scrollY: number;
}

export interface ScrollPosition {
  scrollX: number;
  scrollY: number;
  containers?: Record<string, number>;
  anchorSelector?: string;
}

export class NavigationStackManager {
  // Tier 1: Overlays, dropdowns, pickers, bottom sheets, and modals
  private tier1Overlays: OverlayEntry[] = [];

  // Tier 2: Nested sub-screens
  private tier2Subscreens: SubscreenEntry[] = [];

  // Tier 2 (Breadcrumbs): Main tabs and screens history (including 'tools')
  private screenHistory: ScreenHistoryEntry[] = [
    { screen: 'home', scrollX: 0, scrollY: 0 },
  ];

  // Active Screen Tracking & Tab Scroll Memory
  private currentActiveScreen: NavigationScreen = 'home';
  private tabScrollPositions: Map<string, ScrollPosition> = new Map();
  private isRestoringScroll: boolean = false;
  private isTransitioning: boolean = false;
  private isUserTouching: boolean = false;
  private lockedScrollY: number | null = null;
  private wheelTimer: any = null;

  private lastBackPressTime: number = 0;
  private onExitToast?: (message: string) => void;
  private onExitAppHandler?: () => void;
  private onScreenChangeRequest?: (screen: NavigationScreen) => void;
  private listeners: Set<() => void> = new Set();
  private isPoppingScreen: boolean = false;
  private isHandlingPopState: boolean = false;
  private isBackProcessing: boolean = false;

  constructor() {
    if (typeof window !== 'undefined') {
      // Initialize base window history state
      try {
        if (!window.history.state || !window.history.state._finsyncRoot) {
          window.history.replaceState({ _finsyncRoot: true }, '');
        }
      } catch (e) {
        // Fallback for sandboxed frames
      }

      window.addEventListener('popstate', this.handlePopState);

      // Track deliberate user gestures vs programmatic layout contractions
      window.addEventListener('touchstart', () => { this.isUserTouching = true; }, { passive: true });
      window.addEventListener('touchend', () => {
        setTimeout(() => { this.isUserTouching = false; }, 400);
      }, { passive: true });
      window.addEventListener('touchcancel', () => { this.isUserTouching = false; }, { passive: true });
      window.addEventListener('wheel', () => {
        this.isUserTouching = true;
        clearTimeout(this.wheelTimer);
        this.wheelTimer = setTimeout(() => { this.isUserTouching = false; }, 400);
      }, { passive: true });

      // Passive scroll listener: continuously updates active screen scroll position
      window.addEventListener(
        'scroll',
        () => {
          if (this.isRestoringScroll || this.isTransitioning) return;
          const top =
            window.scrollY ||
            document.documentElement.scrollTop ||
            document.body.scrollTop ||
            0;
          const left =
            window.scrollX ||
            document.documentElement.scrollLeft ||
            document.body.scrollLeft ||
            0;

          const existing = this.tabScrollPositions.get(this.currentActiveScreen);

          // Prevent false reset to 0 when document shrinks/collapses during tab/layout switches
          if (top === 0 && existing && existing.scrollY > 10 && !this.isUserTouching) {
            const docHeight = Math.max(
              document.documentElement.scrollHeight,
              document.body.scrollHeight
            );
            if (docHeight <= window.innerHeight + 100) {
              return; // Container is currently collapsed/hidden, do not wipe saved scroll
            }
          }

          this.tabScrollPositions.set(this.currentActiveScreen, {
            scrollX: left,
            scrollY: top,
            containers: existing?.containers,
            anchorSelector: existing?.anchorSelector,
          });
        },
        { passive: true }
      );

      // Initialize Capacitor native lifecycle and hardware back button
      capacitorLifecycle.init({
        onHardwareBack: () => this.handleHardwareBack(),
      });
    }
  }

  public setExitToastHandler(handler: (msg: string) => void) {
    this.onExitToast = handler;
  }

  public setExitAppHandler(handler: () => void) {
    this.onExitAppHandler = handler;
  }

  public setScreenChangeHandler(handler: (screen: NavigationScreen) => void) {
    this.onScreenChangeRequest = handler;
  }

  public setTabChangeHandler(handler: (tab: ActiveTab) => void) {
    this.onScreenChangeRequest = (screen) => {
      if (screen !== 'tools') {
        handler(screen);
      }
    };
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify() {
    if (typeof queueMicrotask === 'function') {
      queueMicrotask(() => {
        this.listeners.forEach((l) => {
          try {
            l();
          } catch (e) {
            console.warn('[NavigationManager]: listener error', e);
          }
        });
      });
    } else {
      setTimeout(() => {
        this.listeners.forEach((l) => {
          try {
            l();
          } catch (e) {
            console.warn('[NavigationManager]: listener error', e);
          }
        });
      }, 0);
    }
  }

  /**
   * Synchronize browser history with the current navigation stack capability.
   * Ensures that a browser back button / swipe back gesture will trigger popstate,
   * without creating orphaned zombie states.
   */
  private syncHistoryState() {
    if (typeof window === 'undefined') return;
    try {
      if (this.canGoBack()) {
        if (!window.history.state || !window.history.state._canGoBack) {
          window.history.pushState({ _canGoBack: true }, '');
        }
      } else {
        if (window.history.state && window.history.state._canGoBack) {
          window.history.replaceState({ _finsyncRoot: true }, '');
        }
      }
    } catch (e) {
      // Ignore sandboxed iframe errors
    }
  }

  // =========================================================================
  // SCROLL POSITION MANAGEMENT ENGINE
  // =========================================================================

  public setCurrentScreen(screen: NavigationScreen) {
    this.currentActiveScreen = screen;
  }

  public getCurrentActiveScreen(): NavigationScreen {
    return this.currentActiveScreen;
  }

  public startTransition(targetScreen?: NavigationScreen) {
    this.isTransitioning = true;
    if (this.currentActiveScreen) {
      this.saveTabScroll(this.currentActiveScreen);
    }
    if (targetScreen) {
      this.currentActiveScreen = targetScreen;
    }
  }

  public endTransition() {
    // Release transition lock on next animation frame
    requestAnimationFrame(() => {
      this.isTransitioning = false;
    });
  }

  /**
   * Captures and stores current scroll positions (window and optional container)
   */
  public saveTabScroll(tab: NavigationScreen, containerSelector?: string, anchorSelector?: string) {
    if (typeof window === 'undefined') return;
    const scrollY =
      window.scrollY ||
      document.documentElement.scrollTop ||
      document.body.scrollTop ||
      0;
    const scrollX =
      window.scrollX ||
      document.documentElement.scrollLeft ||
      document.body.scrollLeft ||
      0;

    const existing = this.tabScrollPositions.get(tab);
    const containers = existing?.containers ? { ...existing.containers } : {};

    if (containerSelector) {
      const el = document.querySelector(containerSelector);
      if (el) {
        containers[containerSelector] = el.scrollTop;
      }
    }

    // Never overwrite an existing positive scroll with 0 if window is currently collapsed
    const finalScrollY = (scrollY === 0 && existing && existing.scrollY > 0)
      ? existing.scrollY
      : scrollY;

    this.tabScrollPositions.set(tab, {
      scrollX,
      scrollY: finalScrollY,
      containers,
      anchorSelector: anchorSelector || existing?.anchorSelector,
    });
  }

  public restoreTabScroll(tab: NavigationScreen, containerSelector?: string) {
    if (typeof window === 'undefined') return;
    const saved = this.tabScrollPositions.get(tab);
    const targetY = saved ? saved.scrollY : 0;
    const targetX = saved ? saved.scrollX : 0;
    const containerTop = containerSelector && saved?.containers ? saved.containers[containerSelector] : undefined;

    this.restoreScroll(targetY, targetX, containerSelector, containerTop, saved?.anchorSelector);
  }

  public restoreScroll(
    targetY: number,
    targetX: number = 0,
    containerSelector?: string,
    containerScrollTop?: number,
    anchorSelector?: string,
    onComplete?: () => void
  ) {
    if (typeof window === 'undefined') {
      if (onComplete) onComplete();
      return;
    }

    this.isRestoringScroll = true;

    const applyScroll = () => {
      window.scrollTo({
        top: targetY,
        left: targetX,
        behavior: 'instant' as ScrollBehavior,
      });
      document.documentElement.scrollTop = targetY;
      document.body.scrollTop = targetY;

      if (containerSelector && containerScrollTop !== undefined) {
        const el = document.querySelector(containerSelector);
        if (el) {
          el.scrollTop = containerScrollTop;
        }
      }

      if (anchorSelector) {
        const anchor = document.querySelector(anchorSelector);
        if (anchor) {
          const rect = anchor.getBoundingClientRect();
          if (rect.bottom < 0 || rect.top > window.innerHeight) {
            anchor.scrollIntoView({ block: 'nearest', behavior: 'instant' });
          }
        }
      }
    };

    applyScroll();

    let attempts = 0;
    const maxAttempts = 12;

    const checkAndRetry = () => {
      attempts++;
      applyScroll();
      const currentY =
        window.scrollY ||
        document.documentElement.scrollTop ||
        document.body.scrollTop ||
        0;

      if (Math.abs(currentY - targetY) <= 4 || attempts >= maxAttempts) {
        this.isRestoringScroll = false;
        if (onComplete) onComplete();
      } else {
        requestAnimationFrame(checkAndRetry);
      }
    };

    requestAnimationFrame(checkAndRetry);
  }

  public isPopping(): boolean {
    return this.isPoppingScreen;
  }

  public ensureScrollUnlocked() {
    if (typeof document === 'undefined') return;
    // Strictly preserve scroll locking if any legitimate overlay remains active
    if (this.tier1Overlays.length > 0) return;

    const docEl = document.documentElement;
    const body = document.body;

    if (docEl.classList.contains('dialog-open')) {
      docEl.classList.remove('dialog-open');
    }
    if (body.classList.contains('dialog-open')) {
      body.classList.remove('dialog-open');
    }

    // Only reset inline styles if any were previously applied
    if (
      body.style.overflow ||
      body.style.overflowX ||
      body.style.overflowY ||
      body.style.position ||
      body.style.top ||
      body.style.width ||
      body.style.touchAction
    ) {
      body.style.overflow = '';
      body.style.overflowX = '';
      body.style.overflowY = '';
      body.style.position = '';
      body.style.top = '';
      body.style.width = '';
      body.style.touchAction = '';
    }

    if (
      docEl.style.overflow ||
      docEl.style.overflowX ||
      docEl.style.overflowY ||
      docEl.style.position ||
      docEl.style.top ||
      docEl.style.width ||
      docEl.style.touchAction
    ) {
      docEl.style.overflow = '';
      docEl.style.overflowX = '';
      docEl.style.overflowY = '';
      docEl.style.position = '';
      docEl.style.top = '';
      docEl.style.width = '';
      docEl.style.touchAction = '';
    }
  }

  private updateBodyScrollLock() {
    if (typeof document === 'undefined' || !document.body) return;
    const hasActiveOverlays = this.tier1Overlays.length > 0;

    if (hasActiveOverlays) {
      if (this.lockedScrollY === null) {
        this.lockedScrollY =
          window.scrollY ||
          document.documentElement.scrollTop ||
          document.body.scrollTop ||
          0;
      }
      document.documentElement.classList.add('dialog-open');
      document.body.classList.add('dialog-open');
    } else {
      this.ensureScrollUnlocked();
      if (this.lockedScrollY !== null) {
        const restoreY = this.lockedScrollY;
        this.lockedScrollY = null;
        window.scrollTo({
          top: restoreY,
          left: 0,
          behavior: 'instant' as ScrollBehavior,
        });
        document.documentElement.scrollTop = restoreY;
        document.body.scrollTop = restoreY;
      }
    }
  }

  // =========================================================================
  // TIER 1: OVERLAYS, DROPDOWNS, PICKERS, BOTTOM SHEETS & MODALS
  // =========================================================================
  public registerOverlay(id: string, name: string, dismiss: () => void, canDismiss?: () => boolean): () => void {
    const token = Symbol(id);
    const existingIdx = this.tier1Overlays.findIndex((o) => o.id === id);
    if (existingIdx !== -1) {
      this.tier1Overlays[existingIdx].dismiss = dismiss;
      this.tier1Overlays[existingIdx].canDismiss = canDismiss;
      this.tier1Overlays[existingIdx].name = name;
      this.tier1Overlays[existingIdx].token = token;
      return () => this.removeOverlay(id, token);
    }

    const entry: OverlayEntry = {
      id,
      name,
      dismiss,
      canDismiss,
      timestamp: Date.now(),
      token,
    };

    this.tier1Overlays.push(entry);
    this.updateBodyScrollLock();

    this.syncHistoryState();
    this.notify();

    return () => this.removeOverlay(id, token);
  }

  private removeOverlay(id: string, token?: symbol) {
    const index = this.tier1Overlays.findIndex(entry => entry.id === id && entry.token === token);
    if (index < 0) return;
    this.tier1Overlays.splice(index, 1);
    this.updateBodyScrollLock();
    this.syncHistoryState();
    this.notify();
  }

  public dismissTopOverlay(): boolean {
    const overlay = this.tier1Overlays.at(-1);
    if (!overlay) return false;
    if (overlay.canDismiss?.() === false) return true;
    this.removeOverlay(overlay.id, overlay.token);
    try {
      overlay.dismiss();
    } catch (e) {
      console.error('[Nav-Tier1]: Error dismissing overlay', e);
    }
    return true;
  }

  // Backward compatibility alias for modals
  public registerModal(id: string, name: string, dismiss: () => void): () => void {
    return this.registerOverlay(`modal_${id}`, name, dismiss);
  }

  // =========================================================================
  // TIER 2: NESTED SUB-SCREENS (Passbook, Holding Detail, Group Details, etc.)
  // =========================================================================
  public registerSubscreen(
    id: string,
    name: string,
    pop: () => void,
    options?: {
      containerSelector?: string;
      parentScreenKey?: string;
      anchorSelector?: string;
    }
  ): () => void {
    const parentKey = options?.parentScreenKey || this.currentActiveScreen;

    // Check if subscreen is already registered
    const existingIdx = this.tier2Subscreens.findIndex((s) => s.id === id);
    if (existingIdx !== -1) {
      this.tier2Subscreens[existingIdx].pop = pop;
      if (options?.anchorSelector) {
        this.tier2Subscreens[existingIdx].anchorSelector = options.anchorSelector;
      }
      return () => {
        this.cleanupSubscreen(id);
      };
    }

    // Capture current scroll positions before entering sub-screen
    const currentWinY =
      typeof window !== 'undefined'
        ? window.scrollY ||
          document.documentElement.scrollTop ||
          document.body.scrollTop ||
          0
        : 0;
    const currentWinX =
      typeof window !== 'undefined'
        ? window.scrollX ||
          document.documentElement.scrollLeft ||
          document.body.scrollLeft ||
          0
        : 0;

    // Fall back to stored tab scroll if window scroll was already collapsed
    const storedTabScroll = this.tabScrollPositions.get(parentKey);
    const scrollY = currentWinY > 0 ? currentWinY : storedTabScroll?.scrollY || 0;
    const scrollX = currentWinX > 0 ? currentWinX : storedTabScroll?.scrollX || 0;

    let containerScrollTop: number | undefined;
    const activeSelector = options?.containerSelector;
    if (activeSelector && typeof document !== 'undefined') {
      const el = document.querySelector(activeSelector);
      if (el) {
        containerScrollTop = el.scrollTop;
      }
    }

    const entry: SubscreenEntry = {
      id,
      name,
      pop,
      scrollX,
      scrollY,
      containerSelector: activeSelector,
      containerScrollTop,
      parentScreenKey: parentKey,
      anchorSelector: options?.anchorSelector,
      popped: false,
      timestamp: Date.now(),
    };

    this.tier2Subscreens.push(entry);

    // Forward Navigation Rule: New subscreen always leads to the top of the scroll (0, 0)
    if (typeof window !== 'undefined') {
      this.ensureScrollUnlocked();
      if (currentWinY > 0 || currentWinX > 0) {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      }
    }

    this.syncHistoryState();
    this.notify();

    return () => {
      this.cleanupSubscreen(id);
    };
  }

  private cleanupSubscreen(id: string) {
    const idx = this.tier2Subscreens.findIndex((s) => s.id === id);
    if (idx !== -1) {
      const entry = this.tier2Subscreens.splice(idx, 1)[0];
      this.ensureScrollUnlocked();
      // If the subscreen was closed from within the UI (not via handleHardwareBack),
      // seamlessly restore the parent screen's scroll position!
      if (!entry.popped) {
        entry.popped = true;
        this.restoreScroll(
          entry.scrollY,
          entry.scrollX,
          entry.containerSelector,
          entry.containerScrollTop,
          entry.anchorSelector
        );
      }
      this.syncHistoryState();
      this.notify();
    }
  }

  // =========================================================================
  // TIER 2: SCREEN / TAB NAVIGATION BREADCRUMBS (INCLUDING TOOLS AS A SCREEN)
  // =========================================================================
  public pushScreen(screen: NavigationScreen): void {
    if (this.isPoppingScreen) {
      return;
    }

    const current = this.screenHistory[this.screenHistory.length - 1];
    if (current && current.screen === screen) {
      return;
    }

    // Save scroll position of previous screen
    if (current && typeof window !== 'undefined') {
      this.saveTabScroll(current.screen);
      const saved = this.tabScrollPositions.get(current.screen);
      if (saved) {
        current.scrollX = saved.scrollX;
        current.scrollY = saved.scrollY;
      }
    }

    this.currentActiveScreen = screen;

    // Limit screen history stack to 15 entries to prevent unbounded growth
    if (this.screenHistory.length >= 15) {
      this.screenHistory.shift();
    }

    this.screenHistory.push({ screen, scrollX: 0, scrollY: 0 });

    // Forward Navigation Rule: New screen/tab always leads to top of scroll (0, 0)
    if (typeof window !== 'undefined') {
      this.ensureScrollUnlocked();
      const top =
        window.scrollY ||
        document.documentElement.scrollTop ||
        document.body.scrollTop ||
        0;
      if (top > 0) {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      }
    }

    this.syncHistoryState();
    this.notify();
  }

  public pushTab(tab: ActiveTab): void {
    this.pushScreen(tab);
  }

  public replaceCurrentScreen(screen: NavigationScreen): void {
    if (this.isPoppingScreen) return;
    if (this.screenHistory.length > 0) {
      this.screenHistory[this.screenHistory.length - 1] = { screen, scrollX: 0, scrollY: 0 };
    } else {
      this.screenHistory = [{ screen, scrollX: 0, scrollY: 0 }];
    }
    this.currentActiveScreen = screen;
    if (typeof window !== 'undefined') {
      this.ensureScrollUnlocked();
      const top =
        window.scrollY ||
        document.documentElement.scrollTop ||
        document.body.scrollTop ||
        0;
      if (top > 0) {
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
        document.documentElement.scrollTop = 0;
        document.body.scrollTop = 0;
      }
    }
    this.syncHistoryState();
    this.notify();
  }

  public getCurrentScreen(): NavigationScreen {
    return this.screenHistory[this.screenHistory.length - 1]?.screen || 'home';
  }

  public getScreenHistory(): NavigationScreen[] {
    return this.screenHistory.map((s) => s.screen);
  }

  // =========================================================================
  // SMART 3-TIER HARDWARE & GESTURE BACK-BUTTON DISPATCHER
  // =========================================================================
  public handleHardwareBack(): boolean {
    if (keyboardManager.dismissAndroidImeOnBack()) return true;
    if (dismissChartTooltips()) return true;
    const isAtRootForConfirm =
      this.tier1Overlays.length === 0 &&
      this.tier2Subscreens.length === 0 &&
      (this.getCurrentScreen() === 'home' || this.screenHistory.length <= 1) &&
      this.lastBackPressTime > 0;

    if (this.isBackProcessing && !isAtRootForConfirm) {
      return true;
    }
    this.isBackProcessing = true;
    setTimeout(() => {
      this.isBackProcessing = false;
    }, 180);

    // -----------------------------------------------------------------------
    // TIER 1 PRIORITY: Dismiss any open dropdown, date picker, bottom sheet, or modal
    // -----------------------------------------------------------------------
    if (this.dismissTopOverlay()) return true;

    // -----------------------------------------------------------------------
    // TIER 2 PRIORITY: Pop nested sub-screen & restore previous scroll position
    // -----------------------------------------------------------------------
    if (this.tier2Subscreens.length > 0) {
      const subscreen = this.tier2Subscreens.pop()!;
      subscreen.popped = true;
      try {
        subscreen.pop();
      } catch (e) {
        console.error('[Nav-Tier2]: Error popping subscreen', e);
      }

      this.ensureScrollUnlocked();

      // Accurately restore previous list scroll position immediately
      this.restoreScroll(
        subscreen.scrollY,
        subscreen.scrollX,
        subscreen.containerSelector,
        subscreen.containerScrollTop,
        subscreen.anchorSelector
      );

      this.syncHistoryState();
      this.notify();
      return true;
    }

    // -----------------------------------------------------------------------
    // TIER 3 PRIORITY: Root view / Home screen 2.5-second double-back exit confirmation pattern
    // -----------------------------------------------------------------------
    if (
      this.tier1Overlays.length === 0 &&
      this.tier2Subscreens.length === 0 &&
      this.getCurrentScreen() === 'home'
    ) {
      const now = Date.now();
      const elapsed = now - this.lastBackPressTime;

      if (elapsed < 2500) {
        this.lastBackPressTime = 0;
        if (this.onExitAppHandler) {
          this.onExitAppHandler();
        } else {
          void capacitorLifecycle.exitApp();
        }
        return false;
      } else {
        this.lastBackPressTime = now;
        if (this.onExitToast) {
          this.onExitToast('Press back again to exit FinSync');
        }
        return true;
      }
    }

    // -----------------------------------------------------------------------
    // TIER 2 (Breadcrumbs): Pop screen history back to previous screen
    // -----------------------------------------------------------------------
    if (this.screenHistory.length > 1) {
      this.screenHistory.pop();
      const prev = this.screenHistory[this.screenHistory.length - 1];

      this.ensureScrollUnlocked();

      this.isPoppingScreen = true;
      this.currentActiveScreen = prev.screen;
      if (this.onScreenChangeRequest) {
        this.onScreenChangeRequest(prev.screen);
      }

      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          this.restoreTabScroll(prev.screen);
          this.isPoppingScreen = false;
        });
      } else {
        this.isPoppingScreen = false;
      }

      this.syncHistoryState();
      this.notify();
      return true;
    }

    // Fallback double-back exit confirmation
    const now = Date.now();
    const elapsed = now - this.lastBackPressTime;

    if (elapsed < 2500) {
      this.lastBackPressTime = 0;
      if (this.onExitAppHandler) {
        this.onExitAppHandler();
      } else {
        void capacitorLifecycle.exitApp();
      }
      return false;
    } else {
      this.lastBackPressTime = now;
      if (this.onExitToast) {
        this.onExitToast('Press back again to exit FinSync');
      }
      return true;
    }
  }

  /**
   * UI Back Button action (invoked by header arrow buttons and custom onBack triggers)
   */
  public goBack(): void {
    this.handleHardwareBack();
  }

  public canGoBack(): boolean {
    return (
      this.tier1Overlays.length > 0 ||
      this.tier2Subscreens.length > 0 ||
      this.screenHistory.length > 1
    );
  }

  public getActiveSubscreensCount(): number {
    return this.tier2Subscreens.length;
  }

  public getActiveOverlaysCount(): number {
    return this.tier1Overlays.length;
  }

  private handlePopState = (event: PopStateEvent) => {
    if (this.isHandlingPopState || this.isBackProcessing) return;
    this.isHandlingPopState = true;
    try {
      this.handleHardwareBack();
    } finally {
      this.isHandlingPopState = false;
    }
  };
}

export const navigationManager = new NavigationStackManager();
