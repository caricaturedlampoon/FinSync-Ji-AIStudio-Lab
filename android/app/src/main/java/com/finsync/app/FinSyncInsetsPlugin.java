package com.finsync.app;

import android.content.res.Configuration;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "FinSyncInsets")
public class FinSyncInsetsPlugin extends Plugin {
    private PluginCall subscriber;

    @Override
    public void load() {
        WebView webView = getBridge().getWebView();
        ViewCompat.setOnApplyWindowInsetsListener(webView, (view, insets) -> {
            updateInsets(insets);
            return insets;
        });
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView view) {
                releaseSubscriber();
            }
        });
        ViewCompat.requestApplyInsets(webView);
    }

    @PluginMethod(returnType = PluginMethod.RETURN_CALLBACK)
    public void watchInsets(PluginCall call) {
        call.setKeepAlive(true);
        getBridge().executeOnMainThread(() -> {
            releaseSubscriber();
            subscriber = call;
            // A new document can subscribe after the first native dispatch.
            // Refresh from the attached window if possible, then keep listening for changes.
            WebView webView = getBridge().getWebView();
            WindowInsetsCompat current = ViewCompat.getRootWindowInsets(webView);
            if (current != null) {
                updateInsets(current);
            }
            ViewCompat.requestApplyInsets(webView);
        });
    }

    @Override
    protected void handleOnResume() {
        ViewCompat.requestApplyInsets(getBridge().getWebView());
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration configuration) {
        ViewCompat.requestApplyInsets(getBridge().getWebView());
    }

    @Override
    protected void handleOnDestroy() {
        releaseSubscriber();
    }

    private void updateInsets(WindowInsetsCompat windowInsets) {
        if (subscriber == null) return;

        Insets safeArea = windowInsets.getInsetsIgnoringVisibility(
            WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
        );
        int imeBottom = windowInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom;
        boolean imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime()) || imeBottom > 0;
        float density = getActivity().getResources().getDisplayMetrics().density;

        JSObject payload = new JSObject();
        payload.put("topDp", Math.round(safeArea.top / density));
        payload.put("rightDp", Math.round(safeArea.right / density));
        payload.put("bottomDp", Math.round(safeArea.bottom / density));
        payload.put("leftDp", Math.round(safeArea.left / density));
        payload.put("isImeVisible", imeVisible);
        payload.put("imeHeightPx", imeVisible ? Math.round(imeBottom / density) : 0);
        subscriber.resolve(payload);
    }

    private void releaseSubscriber() {
        if (subscriber != null) {
            subscriber.release(getBridge());
            subscriber = null;
        }
    }
}
