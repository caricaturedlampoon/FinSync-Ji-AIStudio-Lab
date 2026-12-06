import { Capacitor, registerPlugin } from '@capacitor/core';
import { disableNetwork, enableNetwork } from 'firebase/firestore';
import { getInitializedFirestoreDB } from './firebase/firebaseConfig';
import { isAndroidAppResetRequested, setAndroidAppResetRequested } from './androidAppResetState';

interface FinSyncAppResetPlugin {
  requestClearAppData(): Promise<void>;
}

let plugin: FinSyncAppResetPlugin | undefined;

export function canResetAndroidApp(): boolean {
  return Capacitor.getPlatform() === 'android';
}

export async function requestAndroidAppReset(): Promise<void> {
  if (!canResetAndroidApp()) throw new Error('Reset to Zero is available in the Android app.');
  if (isAndroidAppResetRequested()) throw new Error('A reset has already been requested.');
  plugin ??= registerPlugin<FinSyncAppResetPlugin>('FinSyncAppReset');
  setAndroidAppResetRequested(true);

  // Disconnect any existing Firestore transport without draining the app's durable queue.
  const firestore = getInitializedFirestoreDB();
  try {
    if (firestore) {
      // Isolate the SDK transport, while allowing Android to clear a stalled client too.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>(resolve => { deadline = setTimeout(resolve, 1000); });
      try {
        await Promise.race([disableNetwork(firestore), timeout]);
      } catch {
        // Android force-stops the process before clearing data.
      } finally {
        clearTimeout(deadline);
      }
    }
    await plugin.requestClearAppData();
    // Leave synchronization paused and the reset busy. Android owns the process shutdown.
  } catch (error) {
    setAndroidAppResetRequested(false);
    if (firestore) void Promise.resolve().then(() => enableNetwork(firestore)).catch(() => undefined);
    throw error;
  }
}
