import { Keyboard } from '@capacitor/keyboard';
import { Capacitor, registerPlugin } from '@capacitor/core';

type KeyboardListener = (isOpen: boolean, keyboardHeight: number) => void;

interface NativeInsetsPayload {
  topDp: number;
  rightDp: number;
  bottomDp: number;
  leftDp: number;
  isImeVisible: boolean;
  imeHeightPx: number;
}

const FinSyncInsets = registerPlugin<{
  watchInsets(
    options: Record<string, never>,
    callback: (payload: NativeInsetsPayload | null, error?: Error) => void,
  ): Promise<string>;
}>('FinSyncInsets');

const NON_KEYBOARD_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'date',
  'datetime-local',
  'month',
  'week',
  'time',
  'color',
  'range',
  'image',
  'hidden',
]);

/** The browser can already exclude some or all of the window covered by the native IME. */
export function getKeyboardOverlap(layoutHeight: number, visibleBottom: number, unoccludedHeight: number, nativeInset: number): number {
  const imeTop = Math.max(0, Math.max(layoutHeight, unoccludedHeight) - nativeInset);
  return Math.max(0, layoutHeight - Math.min(layoutHeight, visibleBottom, imeTop));
}

export function isEditableTextElement(el: Element | EventTarget | null): boolean {
  if (!el || typeof (el as HTMLElement).tagName !== 'string') return false;
  const htmlEl = el as HTMLElement;
  if ((htmlEl as HTMLInputElement).disabled || (htmlEl as HTMLInputElement).readOnly) {
    return false;
  }
  if (htmlEl.getAttribute('inputmode') === 'none') {
    return false;
  }

  const tag = htmlEl.tagName.toUpperCase();
  if (tag === 'INPUT') {
    const type = ((htmlEl as HTMLInputElement).type || 'text').toLowerCase();
    return !NON_KEYBOARD_INPUT_TYPES.has(type);
  }
  if (tag === 'TEXTAREA') {
    return true;
  }
  if (htmlEl.isContentEditable || htmlEl.getAttribute('role') === 'textbox') {
    return true;
  }
  return false;
}

export class KeyboardManager {
  private isKeyboardOpen: boolean = false;
  private currentKeyboardHeight: number = 0;
  private nativeKeyboardOpen: boolean = false;
  private nativeKeyboardHeight: number = 0;
  private viewportKeyboardOpen: boolean = false;
  private viewportKeyboardHeight: number = 0;
  private baselineViewportHeight: number = 0;
  private baselineViewportWidth: number = 0;
  private androidUnoccludedHeight: number = 0;
  private androidViewportWidth: number = 0;
  private androidGeometry = false;
  private listeners: Set<KeyboardListener> = new Set();
  private isInitialized: boolean = false;
  private focusOutTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollFrame: number | null = null;
  private cleanupFns: Array<() => void> = [];

  public init() {
    if (this.isInitialized || typeof window === 'undefined') return;
    this.isInitialized = true;

    const isNative = Capacitor.isNativePlatform();
    const isAndroid = Capacitor.getPlatform() === 'android';
    const initialViewport = window.visualViewport;
    this.baselineViewportHeight = Math.max(window.innerHeight || 0, initialViewport?.height || 0);
    this.baselineViewportWidth = initialViewport?.width || window.innerWidth || 0;

    if (isAndroid) {
      this.androidGeometry = true;
      this.androidUnoccludedHeight = window.innerHeight;
      this.androidViewportWidth = window.innerWidth;
    }

    // Android gets its keyboard geometry and visibility from the window insets stream.
    if (isNative) {
      try {
        void Keyboard.addListener('keyboardDidShow', (info) => {
          if (!isAndroid) this.setNativeKeyboardState(true, info.keyboardHeight || 0);
          this.scheduleScrollActiveElementIntoView();
        }).catch(() => undefined);

        if (!isAndroid) {
          Keyboard.addListener('keyboardWillShow', (info) => {
            this.setNativeKeyboardState(true, info.keyboardHeight || 0);
          });

          Keyboard.addListener('keyboardWillHide', () => {
            this.setNativeKeyboardState(false, 0);
          });

          Keyboard.addListener('keyboardDidHide', () => {
            this.setNativeKeyboardState(false, 0);
          });
        }
      } catch (err) {
        console.warn('[KeyboardManager]: Capacitor Keyboard listeners not available, using fallback', err);
      }
    }

    if (isAndroid) {
      // Browser measurements describe the portion the WebView already excludes.
      // They never decide whether the native IME is open.
      const updateGeometry = () => {
        this.syncKeyboardOverlap(this.currentKeyboardHeight);
        if (this.isKeyboardOpen) this.scheduleScrollActiveElementIntoView();
      };
      window.addEventListener('resize', updateGeometry);
      window.visualViewport?.addEventListener('resize', updateGeometry);
      window.visualViewport?.addEventListener('scroll', updateGeometry);
      this.cleanupFns.push(() => {
        window.removeEventListener('resize', updateGeometry);
        window.visualViewport?.removeEventListener('resize', updateGeometry);
        window.visualViewport?.removeEventListener('scroll', updateGeometry);
      });
    }

    // 2. Visual Viewport API fallback (Web & PWA only — native platforms rely on native IME/Keyboard events)
    if (!isNative && window.visualViewport) {
      const handleViewport = () => {
        this.evaluateVisualViewport();
      };

      window.visualViewport.addEventListener('resize', handleViewport);
      window.addEventListener('resize', handleViewport);
      this.cleanupFns.push(() => {
        window.visualViewport?.removeEventListener('resize', handleViewport);
        window.removeEventListener('resize', handleViewport);
      });
    }

    // 3. Scroll focused input into view on focusin (NEVER force keyboard-open from focusin alone)
    const handleFocusIn = (e: FocusEvent) => {
      if (this.focusOutTimer !== null) {
        clearTimeout(this.focusOutTimer);
        this.focusOutTimer = null;
      }
      if (isEditableTextElement(e.target)) {
        if (this.isKeyboardOpen) this.scheduleScrollActiveElementIntoView();
      }
    };

    const handleFocusOut = () => {
      if (isAndroid) return; // Native IME snapshots own dismissal and resize on Android.
      if (this.focusOutTimer !== null) {
        clearTimeout(this.focusOutTimer);
      }
      this.focusOutTimer = setTimeout(() => {
        this.focusOutTimer = null;
        if (!isEditableTextElement(document.activeElement)) {
          if (!isNative && this.viewportKeyboardOpen) {
            this.setViewportKeyboardState(false, 0);
          } else {
            // Re-sync DOM classes in case anything left stale keyboard-open
            this.reconcileKeyboardState();
          }
        }
      }, 120);
    };

    const handleVisibilityOrPageShow = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!isNative) {
        this.evaluateVisualViewport();
      } else {
        this.reconcileKeyboardState();
      }
    };

    window.addEventListener('focusin', handleFocusIn);
    window.addEventListener('focusout', handleFocusOut);
    document.addEventListener('visibilitychange', handleVisibilityOrPageShow);
    window.addEventListener('pageshow', handleVisibilityOrPageShow);
    this.cleanupFns.push(() => {
      window.removeEventListener('focusin', handleFocusIn);
      window.removeEventListener('focusout', handleFocusOut);
      document.removeEventListener('visibilitychange', handleVisibilityOrPageShow);
      window.removeEventListener('pageshow', handleVisibilityOrPageShow);
    });

    // Ensure clean initial DOM state (no stale keyboard-open class)
    this.reconcileKeyboardState();
  }

  public waitForAndroidInsets(): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const fallbackTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        console.warn('[KeyboardManager]: Initial Android insets delivery timed out; mounting with platform CSS defaults');
        this.setNativeKeyboardState(false, 0);
        resolve();
      }, 1500);
      const finish = () => {
        if (settled) return false;
        settled = true;
        clearTimeout(fallbackTimer);
        return true;
      };

      void FinSyncInsets.watchInsets({}, (payload, error) => {
        if (error) {
          if (finish()) {
            console.warn('[KeyboardManager]: Initial Android insets delivery failed; mounting with platform CSS defaults', error);
            this.setNativeKeyboardState(false, 0);
            resolve();
          }
          return;
        }
        if (!payload || typeof payload.isImeVisible !== 'boolean') return;
        const { topDp, rightDp, bottomDp, leftDp, imeHeightPx } = payload;
        if (![topDp, rightDp, bottomDp, leftDp, imeHeightPx].every(value => Number.isFinite(value) && value >= 0)) {
          return;
        }

        const { style } = document.documentElement;
        style.setProperty('--safe-area-top', `${topDp}px`);
        style.setProperty('--safe-area-right', `${rightDp}px`);
        style.setProperty('--safe-area-bottom', `${bottomDp}px`);
        style.setProperty('--safe-area-left', `${leftDp}px`);
        this.setNativeKeyboardState(payload.isImeVisible, imeHeightPx);
        this.scheduleScrollActiveElementIntoView();
        // CSS and keyboard state must be in place before React can mount. The
        // callback remains active after this first payload so later IME and
        // navigation-inset changes continue to update the shared layout.
        if (finish()) resolve();
      }).catch(error => {
        if (finish()) {
          console.warn('[KeyboardManager]: Initial Android insets bridge unavailable; mounting with platform CSS defaults', error);
          this.setNativeKeyboardState(false, 0);
          resolve();
        }
      });
    });
  }

  public setNativeKeyboardState(isOpen: boolean, height: number) {
    this.nativeKeyboardOpen = isOpen;
    this.nativeKeyboardHeight = isOpen ? Math.max(0, Math.round(height)) : 0;
    if (!isOpen) {
      // Native IME dismissal is authoritative on Android/iOS
      this.viewportKeyboardOpen = false;
      this.viewportKeyboardHeight = 0;
    }
    this.reconcileKeyboardState();
  }

  public setViewportKeyboardState(isOpen: boolean, height: number) {
    this.viewportKeyboardOpen = isOpen;
    this.viewportKeyboardHeight = isOpen ? Math.max(0, Math.round(height)) : 0;
    this.reconcileKeyboardState();
  }

  private isTouchCapableDevice(): boolean {
    if (typeof window === 'undefined') return false;
    const coarse =
      typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    return coarse || 'ontouchstart' in window || (navigator?.maxTouchPoints ?? 0) > 0;
  }

  public evaluateVisualViewport() {
    if (typeof window === 'undefined' || !window.visualViewport) return;
    const viewport = window.visualViewport;
    const vw = viewport.width || window.innerWidth;
    const vh = viewport.height || window.innerHeight;
    const innerH = window.innerHeight || vh;

    // Reset baseline when orientation/width changes (rotation, split-screen, desktop resize)
    if (Math.abs(vw - this.baselineViewportWidth) > 40) {
      this.baselineViewportWidth = vw;
      this.baselineViewportHeight = Math.max(innerH, vh);
    }

    const activeIsInput = isEditableTextElement(document.activeElement);

    // Grow baseline when window expands or no virtual keyboard is present
    if (!activeIsInput || Math.max(innerH, vh) >= this.baselineViewportHeight) {
      if (Math.max(innerH, vh) > this.baselineViewportHeight || !this.viewportKeyboardOpen) {
        this.baselineViewportHeight = Math.max(innerH, vh);
      }
    }

    // 1. Visual viewport shrunk relative to layout viewport (e.g. iOS Safari / resizes-visual)
    const visualDiff = innerH - vh;
    const visualShrinkOpen = visualDiff > 140;

    // 2. Layout viewport shrunk while an editable input is focused on a touch device (resizes-content)
    const baselineDiff = this.baselineViewportHeight - vh;
    const layoutShrinkOpen =
      this.isTouchCapableDevice() && activeIsInput && baselineDiff > 140;

    const isOpen = visualShrinkOpen || layoutShrinkOpen;
    const calculatedH = isOpen ? Math.round(Math.max(visualDiff, baselineDiff)) : 0;

    this.setViewportKeyboardState(isOpen, calculatedH);
    if (isOpen) {
      this.scheduleScrollActiveElementIntoView();
    }
  }

  private reconcileKeyboardState() {
    const nextOpen = this.nativeKeyboardOpen || this.viewportKeyboardOpen;
    const nextHeight = nextOpen
      ? Math.max(this.nativeKeyboardHeight, this.viewportKeyboardHeight)
      : 0;
    const changed = this.isKeyboardOpen !== nextOpen || this.currentKeyboardHeight !== nextHeight;

    this.isKeyboardOpen = nextOpen;
    this.currentKeyboardHeight = nextHeight;

    this.syncDomClasses(nextOpen, nextHeight);

    if (changed) {
      this.listeners.forEach((listener) => listener(nextOpen, nextHeight));
      if (nextOpen) this.scheduleScrollActiveElementIntoView();
    }
  }

  private syncDomClasses(isOpen: boolean, height: number) {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    const body = document.body;

    if (isOpen) {
      root.classList.add('keyboard-open');
      body?.classList.add('keyboard-open');
      root.style.setProperty('--keyboard-height', `${height}px`);
    } else {
      root.classList.remove('keyboard-open');
      body?.classList.remove('keyboard-open');
      root.style.setProperty('--keyboard-height', '0px');
    }
    this.syncKeyboardOverlap(height);
  }

  private syncKeyboardOverlap(nativeInset: number) {
    const layoutHeight = window.innerHeight;
    const viewport = window.visualViewport;
    const visibleBottom = viewport ? viewport.offsetTop + viewport.height : layoutHeight;

    if (this.androidGeometry) {
      if (window.innerWidth !== this.androidViewportWidth) {
        this.androidViewportWidth = window.innerWidth;
        this.androidUnoccludedHeight = layoutHeight;
      } else if ((!this.nativeKeyboardOpen && !isEditableTextElement(document.activeElement)) ||
                 layoutHeight > this.androidUnoccludedHeight) {
        // Preserve the pre-IME height if a WebView resize arrives before the native snapshot.
        this.androidUnoccludedHeight = layoutHeight;
      }
    }
    const overlap = this.isKeyboardOpen
      ? (this.androidGeometry
          ? getKeyboardOverlap(layoutHeight, visibleBottom, this.androidUnoccludedHeight, nativeInset)
          : Math.max(0, layoutHeight - visibleBottom))
      : 0;
    document.documentElement.style.setProperty('--keyboard-available-height', `${layoutHeight - overlap}px`);
  }

  public dismissKeyboard() {
    if (typeof document !== 'undefined' && isEditableTextElement(document.activeElement)) {
      (document.activeElement as HTMLElement).blur();
    }
    if (this.nativeKeyboardOpen && Capacitor.isNativePlatform()) {
      void Keyboard.hide().catch(() => undefined);
    }
  }

  public dismissAndroidImeOnBack(): boolean {
    if (Capacitor.getPlatform() !== 'android' || !this.nativeKeyboardOpen) return false;
    this.dismissKeyboard();
    return true;
  }

  public scrollActiveElementIntoView() {
    const active = document.activeElement as HTMLElement | null;
    if (!active || !isEditableTextElement(active) || active.closest('[inert], [aria-hidden="true"]')) return;
    const body = active.closest<HTMLElement>('.keyboard-aware-scroll');
    if (!body || body.scrollHeight <= body.clientHeight) return;

    const rect = body.getBoundingClientRect();
    const viewport = window.visualViewport;
    const top = Math.max(rect.top + body.clientTop, viewport?.offsetTop ?? 0);
    const bottom = Math.min(rect.top + body.clientTop + body.clientHeight,
      viewport ? viewport.offsetTop + viewport.height : window.innerHeight);
    if (bottom <= top) return;
    const front = document.elementFromPoint((rect.left + rect.right) / 2, (top + bottom) / 2);
    if (!front || !body.contains(front)) return;
    const field = active.getBoundingClientRect();
    if (field.top < top) body.scrollTop += field.top - top;
    else if (field.bottom > bottom) body.scrollTop += field.bottom - bottom;
  }

  private scheduleScrollActiveElementIntoView() {
    if (this.scrollFrame !== null || typeof window === 'undefined') return;
    const run = () => {
      this.scrollFrame = null;
      if (this.isKeyboardOpen) this.scrollActiveElementIntoView();
    };
    if (typeof window.requestAnimationFrame === 'function') {
      this.scrollFrame = window.requestAnimationFrame(run);
    } else {
      run();
    }
  }

  public subscribe(listener: KeyboardListener): () => void {
    this.listeners.add(listener);
    // Emit current state immediately
    listener(this.isKeyboardOpen, this.currentKeyboardHeight);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public destroy() {
    if (this.focusOutTimer !== null) {
      clearTimeout(this.focusOutTimer);
      this.focusOutTimer = null;
    }
    if (this.scrollFrame !== null && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(this.scrollFrame);
      this.scrollFrame = null;
    }
    this.cleanupFns.forEach((fn) => fn());
    this.cleanupFns = [];
    this.nativeKeyboardOpen = false;
    this.nativeKeyboardHeight = 0;
    this.viewportKeyboardOpen = false;
    this.viewportKeyboardHeight = 0;
    this.isKeyboardOpen = false;
    this.currentKeyboardHeight = 0;
    this.isInitialized = false;
    this.syncDomClasses(false, 0);
  }

  public get isOpen(): boolean {
    return this.isKeyboardOpen;
  }

  public get keyboardHeight(): number {
    return this.currentKeyboardHeight;
  }
}

export const keyboardManager = new KeyboardManager();
