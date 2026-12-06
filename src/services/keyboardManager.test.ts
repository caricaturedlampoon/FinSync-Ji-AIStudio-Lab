import assert from 'node:assert/strict';
import { mock } from 'node:test';

let sendInsets: (payload: object) => void;
let android = false;
let hideCount = 0;
mock.module('@capacitor/core', {
  namedExports: {
    Capacitor: { isNativePlatform: () => android, getPlatform: () => android ? 'android' : 'web' },
    registerPlugin: () => ({
      watchInsets: async (_options: object, callback: typeof sendInsets) => {
        sendInsets = callback;
        return 'inset-subscription';
      },
    }),
  },
});
mock.module('@capacitor/keyboard', { namedExports: { Keyboard: {
  addListener: async () => ({ remove: async () => {} }),
  hide: async () => { hideCount++; },
} } });

const { KeyboardManager, getKeyboardOverlap, isEditableTextElement } = await import('./keyboardManager');

type ListenerFn = (...args: any[]) => void;

function createMockDomEnv(options?: {
  innerHeight?: number;
  innerWidth?: number;
  screenHeight?: number;
  coarsePointer?: boolean;
}) {
  const listeners = new Map<string, Set<ListenerFn>>();
  const docListeners = new Map<string, Set<ListenerFn>>();
  const vpListeners = new Map<string, Set<ListenerFn>>();

  const createClassList = () => {
    const set = new Set<string>();
    return {
      add: (...cls: string[]) => cls.forEach((c) => set.add(c)),
      remove: (...cls: string[]) => cls.forEach((c) => set.delete(c)),
      contains: (c: string) => set.has(c),
      values: () => Array.from(set),
    };
  };

  const createStyle = () => {
    const map = new Map<string, string>();
    return {
      setProperty: (k: string, v: string) => map.set(k, v),
      removeProperty: (k: string) => map.delete(k),
      getPropertyValue: (k: string) => map.get(k) || '',
    };
  };

  const documentElement = {
    classList: createClassList(),
    style: createStyle(),
  };

  const body = {
    classList: createClassList(),
    style: createStyle(),
  };

  const visualViewport = {
    height: options?.innerHeight ?? 800,
    width: options?.innerWidth ?? 400,
    offsetTop: 0,
    addEventListener: (ev: string, fn: ListenerFn) => {
      if (!vpListeners.has(ev)) vpListeners.set(ev, new Set());
      vpListeners.get(ev)!.add(fn);
    },
    removeEventListener: (ev: string, fn: ListenerFn) => {
      vpListeners.get(ev)?.delete(fn);
    },
  };

  const mockDocument: any = {
    documentElement,
    body,
    activeElement: body,
    hidden: false,
    addEventListener: (ev: string, fn: ListenerFn) => {
      if (!docListeners.has(ev)) docListeners.set(ev, new Set());
      docListeners.get(ev)!.add(fn);
    },
    removeEventListener: (ev: string, fn: ListenerFn) => {
      docListeners.get(ev)?.delete(fn);
    },
  };

  const mockWindow: any = {
    innerHeight: options?.innerHeight ?? 800,
    innerWidth: options?.innerWidth ?? 400,
    screen: { height: options?.screenHeight ?? 1080 },
    visualViewport,
    matchMedia: (query: string) => ({
      matches: query === '(pointer: coarse)' ? Boolean(options?.coarsePointer) : false,
    }),
    addEventListener: (ev: string, fn: ListenerFn) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    },
    removeEventListener: (ev: string, fn: ListenerFn) => {
      listeners.get(ev)?.delete(fn);
    },
  };

  const emitWindow = (ev: string, payload?: any) => {
    listeners.get(ev)?.forEach((fn) => fn(payload));
  };
  const emitViewport = (ev: string, payload?: any) => {
    vpListeners.get(ev)?.forEach((fn) => fn(payload));
  };

  (globalThis as any).window = mockWindow;
  (globalThis as any).document = mockDocument;
  if (options?.coarsePointer) {
    mockWindow.ontouchstart = () => {};
  }

  return { mockWindow, mockDocument, visualViewport, emitWindow, emitViewport };
}

function makeInput(type = 'text', extra: Record<string, any> = {}): Element {
  return {
    tagName: 'INPUT',
    closest: () => null,
    type,
    disabled: false,
    readOnly: false,
    isContentEditable: false,
    getAttribute: (name: string) => extra[name] ?? null,
    scrollIntoView: () => {},
    ...extra,
  } as unknown as Element;
}

async function runTests() {
  assert.equal(getKeyboardOverlap(800, 800, 800, 300), 300, 'unresized WebView needs the full inset');
  assert.equal(getKeyboardOverlap(700, 700, 800, 300), 200, 'partial layout resize needs only the residual');
  assert.equal(getKeyboardOverlap(500, 500, 800, 300), 0, 'layout resize already excludes the IME');
  assert.equal(getKeyboardOverlap(800, 500, 800, 300), 300, 'visual viewport resize is counted once');
  // 1. isEditableTextElement excludes non-keyboard inputs
  assert.equal(isEditableTextElement(makeInput('text')), true);
  assert.equal(isEditableTextElement(makeInput('number')), true);
  assert.equal(isEditableTextElement(makeInput('date')), false);
  assert.equal(isEditableTextElement(makeInput('file')), false);
  assert.equal(isEditableTextElement(makeInput('checkbox')), false);
  assert.equal(isEditableTextElement(makeInput('text', { readOnly: true })), false);
  assert.equal(isEditableTextElement(makeInput('text', { inputmode: 'none' })), false);

  // 2. Desktop / non-touch window with screenDiff > 160 does NOT trigger keyboard-open on resize or focusin
  {
    const env = createMockDomEnv({ innerHeight: 650, innerWidth: 1024, screenHeight: 1080, coarsePointer: false });
    const km = new KeyboardManager();
    km.init();
    assert.equal(km.isOpen, false);
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), false);

    const searchInput = makeInput('text');
    env.mockDocument.activeElement = searchInput;
    env.emitWindow('focusin', { target: searchInput });
    // Focusing an input alone must NOT hide BottomNav via keyboard-open
    assert.equal(km.isOpen, false);
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), false);

    // Viewport resize with no visual/keyboard shrink must NOT false-trigger keyboard-open
    env.emitViewport('resize');
    assert.equal(km.isOpen, false);
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), false);
    km.destroy();
  }

  // 3. Stale keyboard-open class gets cleared cleanly on focusout / reconciliation
  {
    const env = createMockDomEnv({ innerHeight: 800, innerWidth: 400, screenHeight: 844, coarsePointer: true });
    const km = new KeyboardManager();
    km.init();

    // Simulate an external script leaving keyboard-open stuck on DOM
    env.mockDocument.documentElement.classList.add('keyboard-open');
    env.mockDocument.body.classList.add('keyboard-open');
    env.mockDocument.activeElement = env.mockDocument.body;

    env.emitWindow('focusout');
    await new Promise((r) => setTimeout(r, 150));

    assert.equal(km.isOpen, false);
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), false);
    assert.equal(env.mockDocument.body.classList.contains('keyboard-open'), false);
    km.destroy();
  }

  // 4. Native Android insets preserve --safe-area-bottom and apply horizontal cutouts when keyboard opens & closes
  {
    android = true;
    const env = createMockDomEnv({ innerHeight: 800, innerWidth: 400, screenHeight: 844, coarsePointer: true });
    const initial = { topDp: 32, rightDp: 12, bottomDp: 48, leftDp: 24, isImeVisible: false, imeHeightPx: 0 };
    const km = new KeyboardManager();
    km.init();
    let ready = false;
    const startup = km.waitForAndroidInsets().then(() => { ready = true; });

    sendInsets({ ...initial, bottomDp: undefined });
    await Promise.resolve();
    assert.equal(ready, false);
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-top'), '');

    sendInsets(initial);
    await startup;
    assert.equal(ready, true);

    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-top'), '32px');
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-right'), '12px');
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-bottom'), '48px');
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-left'), '24px');
    assert.equal(km.isOpen, false);

    // Keyboard opens natively
    let blurCount = 0;
    const scroller = {
      scrollTop: 0, clientTop: 0, clientHeight: 280, scrollHeight: 700,
      getBoundingClientRect: () => ({ top: 50, left: 0, right: 400 }),
      contains: (node: Element) => node === env.mockDocument.activeElement,
    };
    let fieldTop = 340;
    const field = makeInput('text', {
      closest: (selector: string) => selector === '.keyboard-aware-scroll' ? scroller : null,
      getBoundingClientRect: () => ({ top: fieldTop - scroller.scrollTop, bottom: fieldTop + 40 - scroller.scrollTop }),
      blur: () => { blurCount++; env.mockDocument.activeElement = env.mockDocument.body; },
    });
    env.mockDocument.activeElement = field;
    env.mockDocument.elementFromPoint = () => field;
    const readAvailableHeight = () => env.mockDocument.documentElement.style.getPropertyValue('--keyboard-available-height');
    // On some devices the layout resize reaches JavaScript before the native IME callback.
    env.mockWindow.innerHeight = env.visualViewport.height = 510;
    env.emitWindow('resize');
    assert.equal(km.isOpen, false);
    sendInsets({ topDp: 32, rightDp: 12, bottomDp: 48, leftDp: 24, isImeVisible: true, imeHeightPx: 290 });
    assert.equal(km.isOpen, true);
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), true);
    assert.equal(env.mockDocument.body.classList.contains('keyboard-open'), true);
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-bottom'), '48px');
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-left'), '24px');

    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--keyboard-height'), '290px');
    assert.equal(readAvailableHeight(), '510px');
    assert.equal(scroller.scrollTop, 50, 'reveal only the clipped amount');
    env.emitWindow('focusin', { target: field });
    assert.equal(scroller.scrollTop, 50, 'already visible fields keep their position');
    const lowerNote = makeInput('text', {
      tagName: 'TEXTAREA',
      closest: (selector: string) => selector === '.keyboard-aware-scroll' ? scroller : null,
      getBoundingClientRect: () => ({ top: 390 - scroller.scrollTop, bottom: 470 - scroller.scrollTop }),
    });
    env.mockDocument.activeElement = lowerNote;
    env.mockDocument.elementFromPoint = () => lowerNote;
    env.emitWindow('focusin', { target: lowerNote });
    assert.equal(scroller.scrollTop, 140, 'moving focus while the IME is already open reveals the lower textarea');
    for (const inactiveAncestor of [{ inert: true }, { ariaHidden: true }]) {
      const hiddenField = makeInput('text', {
        closest: (selector: string) => selector === '.keyboard-aware-scroll' ? scroller : inactiveAncestor,
        getBoundingClientRect: () => ({ top: 390, bottom: 470 }),
      });
      env.mockDocument.activeElement = hiddenField;
      env.mockDocument.elementFromPoint = () => hiddenField;
      env.emitWindow('focusin', { target: hiddenField });
      assert.equal(scroller.scrollTop, 140, 'inert and aria-hidden ancestors prevent reveal');
    }
    env.mockDocument.activeElement = field;
    fieldTop = 430;
    env.mockDocument.elementFromPoint = () => env.mockDocument.body;
    env.emitWindow('focusin', { target: field });
    assert.equal(scroller.scrollTop, 140, 'a covered form cannot scroll itself');
    env.mockWindow.innerHeight = 650;
    env.visualViewport.height = 510;
    env.emitViewport('resize');
    assert.equal(readAvailableHeight(), '510px');
    assert.equal(km.dismissAndroidImeOnBack(), true);
    assert.equal(blurCount, 1);
    assert.equal(hideCount, 1);
    assert.equal(km.isOpen, true, 'wait for the native dismissal snapshot');

    // Keyboard closes and updated navigation/cutout dimensions arrive through the same stream
    sendInsets({ ...initial, rightDp: 0, bottomDp: 24, leftDp: 0 });
    assert.equal(km.isOpen, false);
    assert.equal(km.dismissAndroidImeOnBack(), false);
    assert.equal(readAvailableHeight(), '650px');
    assert.equal(scroller.scrollTop, 140, 'dismissal does not reset form scroll');
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), false);
    assert.equal(env.mockDocument.body.classList.contains('keyboard-open'), false);
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--keyboard-height'), '0px');
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-bottom'), '24px');
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-right'), '0px');
    assert.equal(env.mockDocument.documentElement.style.getPropertyValue('--safe-area-left'), '0px');
    km.destroy();
    android = false;
  }

  // 5. Web touch device resizes-content keyboard open & close (including input unmount without blur)
  {
    const env = createMockDomEnv({ innerHeight: 800, innerWidth: 400, screenHeight: 844, coarsePointer: true });
    const km = new KeyboardManager();
    km.init();

    const textInput = makeInput('text');
    env.mockDocument.activeElement = textInput;
    env.mockWindow.innerHeight = 500;
    env.visualViewport.height = 500;
    env.emitViewport('resize');

    assert.equal(km.isOpen, true);
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), true);

    // User closes modal (input unmounts, activeElement resets to body) and viewport restores
    env.mockDocument.activeElement = env.mockDocument.body;
    env.mockWindow.innerHeight = 800;
    env.visualViewport.height = 800;
    env.emitViewport('resize');

    assert.equal(km.isOpen, false);
    assert.equal(env.mockDocument.documentElement.classList.contains('keyboard-open'), false);
    km.destroy();
  }

  console.log('ALL KEYBOARD MANAGER TESTS PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
