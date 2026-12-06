/**
 * Capacitor mobile lifecycle, splash screen, and system bar synchronization.
 * Seamlessly integrates with native Android Capacitor APIs with graceful Web / PWA fallbacks.
 */

import { App } from '@capacitor/app';
import { SplashScreen } from '@capacitor/splash-screen';
import { Capacitor, registerPlugin, SystemBars, SystemBarsStyle } from '@capacitor/core';
import { Keyboard } from '@capacitor/keyboard';
import { captureNativeInvitationUrls, invitationInbox } from './invitationLinks';

type ResolvedTheme = 'light' | 'dark' | 'black';
export const CAPACITOR_APP_RESUMED = 'finsync:app-resumed';

const NativeFileOpener = registerPlugin<{
  setAppSurface(options: { theme: ResolvedTheme }): Promise<void>;
}>('FileOpener');
const NativeInvitationInbox = registerPlugin<Parameters<typeof invitationInbox.connectNative>[0]>('InvitationInbox');

class CapacitorLifecycleController {
  private foreground = true;
  private isInitialized = false;
  private systemBarStyle?: SystemBarsStyle;
  private onAppPauseCallback?: () => void;
  private onHardwareBackCallback?: () => void;

  public setOnAppPause(callback: () => void) {
    this.onAppPauseCallback = callback;
  }

  public setOnHardwareBack(callback: () => void) {
    this.onHardwareBackCallback = callback;
  }

  public isForeground(): boolean {
    return this.foreground;
  }

  public init(params: {
    onAppPause?: () => void;
    onHardwareBack?: () => void;
  }) {
    if (this.isInitialized || typeof window === 'undefined') {
      if (params.onAppPause) this.onAppPauseCallback = params.onAppPause;
      if (params.onHardwareBack) this.onHardwareBackCallback = params.onHardwareBack;
      return;
    }
    this.isInitialized = true;
    this.onAppPauseCallback = params.onAppPause;
    this.onHardwareBackCallback = params.onHardwareBack;

    try {
      if (Capacitor.isNativePlatform()) {
        // 1. Listen for Android App State Changes (App minimized, screen locked, phone call)
        App.addListener('appStateChange', (state) => {
          this.foreground = state.isActive;
          console.log(`[FinSync:Capacitor]: App state changed -> isActive: ${state.isActive}`);
          if (state.isActive) {
            this.restoreSystemBarTheme();
            window.dispatchEvent(new Event(CAPACITOR_APP_RESUMED));
          } else if (this.onAppPauseCallback) {
            this.onAppPauseCallback();
          }
        });

        // 2. Intercept Native Android Hardware Back Button via Capacitor App Plugin
        App.addListener('backButton', () => {
          console.log('[FinSync:Capacitor]: Hardware back button event received from native container');
          if (this.onHardwareBackCallback) {
            this.onHardwareBackCallback();
          }
        });

        if (Capacitor.getPlatform() === 'android') {
          window.addEventListener('finsync:restore-system-bars', this.restoreSystemBarTheme);
          void Keyboard.addListener('keyboardDidHide', this.restoreSystemBarTheme).catch(() => undefined);
        }

        if (Capacitor.isPluginAvailable('InvitationInbox')) {
          void invitationInbox.connectNative(NativeInvitationInbox).catch(() => undefined);
        } else {
          void captureNativeInvitationUrls(App, invitationInbox);
        }
      } else {
        invitationInbox.receive(window.location.href, window.location.origin);
      }
    } catch (err) {
      console.log('[FinSync:Capacitor]: Running in Web/PWA mode', err);
    }
  }

  /**
   * Programmatically hides the native Android splash screen once database hydration is complete.
   */
  public async hideSplashScreen(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    try {
      await SplashScreen.hide({
        fadeOutDuration: 150,
      });
      console.log('[FinSync:Capacitor]: Splash screen dismissed smoothly.');
    } catch {
      // Running in browser, no-op
    }
  }

  public async setSystemBarTheme(theme: ResolvedTheme): Promise<void> {
    if (Capacitor.getPlatform() !== 'android') return;

    this.systemBarStyle = theme === 'light' ? SystemBarsStyle.Light : SystemBarsStyle.Dark;
    await NativeFileOpener.setAppSurface({ theme }).catch(() => undefined);
    this.restoreSystemBarTheme();
  }

  private restoreSystemBarTheme = () => {
    if (this.systemBarStyle === undefined) return;
    void SystemBars.setStyle({ style: this.systemBarStyle }).catch(() => undefined);
  };

  /**
   * Flushes pending persistence and closes the native application cleanly
   */
  public async exitApp(): Promise<void> {
    try {
      if (this.onAppPauseCallback) {
        this.onAppPauseCallback();
      }
    } catch {
      // Never block app exit if flush listener throws
    }
    try {
      await App.exitApp();
    } catch {
      // In browser, cannot programmatically close tab
    }
  }
}

export const capacitorLifecycle = new CapacitorLifecycleController();
