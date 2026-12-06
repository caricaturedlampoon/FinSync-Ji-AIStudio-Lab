import type { CapacitorConfig } from '@capacitor/cli';
import { KeyboardResize } from '@capacitor/keyboard';

const config: CapacitorConfig = {
  appId: 'com.finsync.app',
  appName: 'FinSync Ji',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
    cleartext: false,
  },
  plugins: {
    CapacitorHttp: {
      enabled: false,
    },
    SplashScreen: {
      launchShowDuration: 2000,
      launchAutoHide: false,
      backgroundColor: '#0037CE',
      androidSplashResourceName: 'splash',
      layoutName: 'launch_splash',
      useDialog: false,
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    SystemBars: {
      style: 'LIGHT',
      // FinSyncInsets forwards one authoritative inset set to the WebView.
      // Keep SystemBars for icon contrast without its separate padding/CSS path.
      insetsHandling: 'disable',
    },
    Keyboard: {
      resize: KeyboardResize.Native,
    },
    LocalNotifications: {
      smallIcon: '@drawable/ic_stat_notification',
      iconColor: '#059669',
      sound: 'beep.wav',
    },
  },
  android: {
    webContentsDebuggingEnabled: false,
  },
};

export default config;
