package com.finsync.app;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.webkit.WebView;
import android.view.WindowManager;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            SplashScreen.installSplashScreen(this);
        }

        Intent launch = getIntent();
        if (InvitationInboxPlugin.invitationToken(launch) != null) {
            if (savedInstanceState == null) {
                InvitationInboxPlugin.remember(this, launch);
            }
            // The bridge redispatches the launch intent when it initializes.
            setIntent(new Intent(launch).setData(null));
        }
        registerPlugin(InvitationInboxPlugin.class);
        registerPlugin(FileOpenerPlugin.class);
        registerPlugin(FinSyncBiometricPlugin.class);
        registerPlugin(FinSyncContactsPlugin.class);
        registerPlugin(FinSyncGooglePlugin.class);
        registerPlugin(FinSyncInsetsPlugin.class);
        registerPlugin(FinSyncAppResetPlugin.class);

        // Capacitor SystemBars controls icon contrast. Enable only the edge-to-edge layout here.
        WindowCompat.enableEdgeToEdge(getWindow());

        super.onCreate(savedInstanceState);

        normalizeWindowChrome();

        // Keep the native backdrop blue until the WebView applies the app theme.
        setAppSurface("splash");
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(false);
        bars.setAppearanceLightNavigationBars(false);

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
                // Handled natively by FileOpenerPlugin to prevent duplicate downloads
            });
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) normalizeWindowChrome();
        if (hasFocus && getBridge() != null) {
            getBridge().triggerWindowJSEvent("finsync:restore-system-bars");
        }
    }

    private void normalizeWindowChrome() {
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        controller.show(WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.navigationBars());
    }

    void setAppSurface(String theme) {
        int surfaceStyle = switch (theme) {
            case "splash" -> R.style.FinSyncSurface_Splash;
            case "dark" -> R.style.FinSyncSurface_Dark;
            case "black" -> R.style.FinSyncSurface_Black;
            default -> R.style.FinSyncSurface_Light;
        };
        // SystemBars reads windowBackground when applying its style, including on configuration changes.
        getTheme().applyStyle(surfaceStyle, true);
        TypedValue background = new TypedValue();
        getTheme().resolveAttribute(android.R.attr.windowBackground, background, true);
        getWindow().getDecorView().setBackgroundColor(background.data);

        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            webView.setBackgroundColor(background.data);
        }
    }
}
