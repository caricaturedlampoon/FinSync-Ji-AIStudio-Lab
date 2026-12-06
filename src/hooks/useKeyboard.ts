import { useState, useEffect } from 'react';
import { keyboardManager } from '../services/keyboardManager';

export interface KeyboardState {
  isOpen: boolean;
  keyboardHeight: number;
}

/**
 * useKeyboard - Reactive React hook for virtual soft keyboard visibility & height.
 * Automatically synchronizes with Capacitor Keyboard events and Visual Viewport API.
 */
export function useKeyboard(): KeyboardState {
  const [keyboard, setKeyboard] = useState<KeyboardState>(() => ({
    isOpen: keyboardManager.isOpen,
    keyboardHeight: keyboardManager.keyboardHeight,
  }));

  useEffect(() => {
    return keyboardManager.subscribe((isOpen, keyboardHeight) => {
      setKeyboard({ isOpen, keyboardHeight });
    });
  }, []);

  return keyboard;
}
