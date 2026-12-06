package com.finsync.app;

import android.app.ActivityManager;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "FinSyncAppReset")
public class FinSyncAppResetPlugin extends Plugin {
    private final AtomicBoolean resetRequested = new AtomicBoolean();

    @PluginMethod
    public void requestClearAppData(PluginCall call) {
        if (!resetRequested.compareAndSet(false, true)) {
            call.reject("A reset has already been requested.");
            return;
        }

        try {
            ActivityManager manager = getContext().getSystemService(ActivityManager.class);
            if (manager != null && manager.clearApplicationUserData()) {
                // Android force-stops the package. A response, if delivered, only acknowledges the request.
                call.resolve();
                return;
            }
        } catch (RuntimeException exception) {
            resetRequested.set(false);
            call.reject("Android could not start clearing FinSync Ji's app data.", exception);
            return;
        }

        resetRequested.set(false);
        call.reject("Android could not start clearing FinSync Ji's app data.");
    }
}
