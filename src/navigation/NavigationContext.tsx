import React, { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import { navigationManager, NavigationScreen } from './navigationManager';
import { useAppUI, useAppActions } from '../context/AppContext';
import { ActiveTab } from '../types';
import { dismissChartTooltips } from '../services/chartTooltipInteraction';

interface NavigationContextType {
  canGoBack: boolean;
  goBack: () => void;
  pushTab: (tab: ActiveTab) => void;
  pushScreen: (screen: NavigationScreen) => void;
}

const NavigationContext = createContext<NavigationContextType | undefined>(undefined);

export const NavigationProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { activeTab, isExtendedToolsOpen } = useAppUI();
  const { showToast, setActiveTab, setIsExtendedToolsOpen } = useAppActions();
  const [canGoBack, setCanGoBack] = useState(() => navigationManager.canGoBack());

  // Connect toast and screen change handlers
  useEffect(() => {
    navigationManager.setExitToastHandler((msg) => {
      showToast(msg, 'info');
    });

    navigationManager.setScreenChangeHandler((screen) => {
      dismissChartTooltips();
      if (screen === 'tools') {
        setIsExtendedToolsOpen(true);
      } else {
        setIsExtendedToolsOpen(false);
        setActiveTab(screen);
      }
    });

    const unsubscribe = navigationManager.subscribe(() => {
      const next = navigationManager.canGoBack();
      setCanGoBack((prev) => (prev === next ? prev : next));
    });

    return () => {
      unsubscribe();
    };
  }, [showToast, setActiveTab, setIsExtendedToolsOpen]);

  // Sync external activeTab changes into navigationManager (when tools is not open)
  useEffect(() => {
    if (!isExtendedToolsOpen && !navigationManager.isPopping()) {
      const currentScreen = navigationManager.getCurrentScreen();
      if (currentScreen === 'tools') {
        navigationManager.replaceCurrentScreen(activeTab);
      } else {
        navigationManager.pushScreen(activeTab);
      }
    }
  }, [activeTab, isExtendedToolsOpen]);

  // Sync isExtendedToolsOpen opening into navigationManager
  useEffect(() => {
    if (isExtendedToolsOpen) {
      navigationManager.pushScreen('tools');
    }
  }, [isExtendedToolsOpen]);

  const goBack = useCallback(() => {
    navigationManager.goBack();
  }, []);

  const pushTab = useCallback((tab: ActiveTab) => {
    navigationManager.pushTab(tab);
  }, []);

  const pushScreen = useCallback((screen: NavigationScreen) => {
    navigationManager.pushScreen(screen);
  }, []);

  const value = useMemo(
    () => ({
      canGoBack,
      goBack,
      pushTab,
      pushScreen,
    }),
    [canGoBack, goBack, pushTab, pushScreen]
  );

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
};

export const useNavigation = (): NavigationContextType => {
  const context = useContext(NavigationContext);
  if (!context) {
    throw new Error('useNavigation must be used within a NavigationProvider');
  }
  return context;
};

/**
 * Hook to automatically register any Tier 1 overlay (modal, sheet, dropdown, or date picker)
 */
export function useRegisterOverlay(
  isOpen: boolean, id: string, title: string, onDismiss: () => void, canDismiss?: () => boolean,
) {
  const dismissRef = React.useRef(onDismiss);
  dismissRef.current = onDismiss;
  const canDismissRef = React.useRef(canDismiss);
  canDismissRef.current = canDismiss;

  useEffect(() => {
    if (!isOpen) return;
    const cleanup = navigationManager.registerOverlay(id, title, () => dismissRef.current(), () => canDismissRef.current?.() ?? true);
    return cleanup;
  }, [isOpen, id, title]);
}

/**
 * Hook to automatically register a modal with the dynamic stack while it is open.
 */
export function useRegisterModal(isOpen: boolean, id: string, title: string, onDismiss: () => void) {
  const dismissRef = React.useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!isOpen) return;
    const cleanup = navigationManager.registerModal(id, title, () => dismissRef.current());
    return cleanup;
  }, [isOpen, id, title]);
}

/**
 * Hook to automatically register a Tier 2 nested sub-screen (e.g. Account passbook or Holding detail)
 */
export function useRegisterSubscreen(
  isActive: boolean,
  id: string,
  title: string,
  onDismiss: () => void,
  options?: {
    containerSelector?: string;
    parentScreenKey?: string;
    anchorSelector?: string;
  }
) {
  const dismissRef = React.useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!isActive) return;
    const cleanup = navigationManager.registerSubscreen(id, title, () => dismissRef.current(), options);
    return cleanup;
  }, [isActive, id, title, options?.containerSelector, options?.parentScreenKey, options?.anchorSelector]);
}

