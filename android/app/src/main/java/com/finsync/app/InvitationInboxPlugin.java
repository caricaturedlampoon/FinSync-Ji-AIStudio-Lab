package com.finsync.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "InvitationInbox")
public class InvitationInboxPlugin extends Plugin {
    private static final String CANONICAL_HOST = "finsync-d4d73.firebaseapp.com";
    private static final String WEB_HOST = "finsyncji.web.app";
    private static final String ACTIVE = "active";
    private static final String NEXT = "next";
    private static final String DISMISSED = "dismissed";
    private static final String DISMISSED_AT = "dismissedAt";
    private static final String REVISION = "revision";
    private static final long DUPLICATE_WINDOW_MS = 5000;
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9]{20,64}");

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("pending_group_invitation", Context.MODE_PRIVATE);
    }

    static String invitationToken(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) return null;
        Uri uri = intent.getData();
        String authority = uri == null ? null : uri.getEncodedAuthority();
        if (uri == null || !"https".equals(uri.getScheme()) ||
                (!matchesHttpsAuthority(authority, CANONICAL_HOST) && !matchesHttpsAuthority(authority, WEB_HOST))) return null;
        String path = uri.getEncodedPath();
        String query = uri.getEncodedQuery();
        boolean validPath = "/join".equals(path) || "/join/".equals(path)
                || "/split/join".equals(path) || "/split/join/".equals(path);
        if (!validPath || query == null) return null;

        String token = null;
        for (String pair : query.split("&")) {
            int separator = pair.indexOf('=');
            String name = separator < 0 ? pair : pair.substring(0, separator);
            if (!"token".equals(Uri.decode(name))) continue;
            if (token != null || separator < 0) return null;
            token = Uri.decode(pair.substring(separator + 1));
            if (!TOKEN.matcher(token).matches()) return null;
        }
        return token;
    }

    private static boolean matchesHttpsAuthority(String authority, String host) {
        return host.equalsIgnoreCase(authority) || (host + ":443").equalsIgnoreCase(authority);
    }

    // Activity launch, warm intent delivery and plugin calls are serialized on the UI thread.
    static boolean remember(Context context, Intent intent) {
        String token = invitationToken(intent);
        if (token == null) return false;
        SharedPreferences pending = preferences(context);
        String active = pending.getString(ACTIVE, null);
        long sinceDismissal = System.currentTimeMillis() - pending.getLong(DISMISSED_AT, 0);
        if (sinceDismissal >= 0 && sinceDismissal < DUPLICATE_WINDOW_MS &&
                fingerprint(token).equals(pending.getString(DISMISSED, null))) return false;
        SharedPreferences.Editor update = pending.edit().putLong(REVISION, pending.getLong(REVISION, 0) + 1);
        if (!token.equals(active) && !token.equals(pending.getString(NEXT, null))) {
            update.putString(active == null ? ACTIVE : NEXT, token);
        }
        return update.commit();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (remember(getContext(), intent)) {
            notifyListeners("changed", snapshot(preferences(getContext())));
        }
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(snapshot(preferences(getContext()))));
    }

    @PluginMethod
    public void dismiss(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            SharedPreferences pending = preferences(getContext());
            String token = call.getString("token");
            if (token != null && token.equals(pending.getString(ACTIVE, null))) {
                if (!pending.edit()
                        .putString(ACTIVE, pending.getString(NEXT, null))
                        .remove(NEXT)
                        .putString(DISMISSED, fingerprint(token))
                        .putLong(DISMISSED_AT, System.currentTimeMillis())
                        .putLong(REVISION, pending.getLong(REVISION, 0) + 1)
                        .commit()) {
                    call.reject("Could not save the invitation state.");
                    return;
                }
            }
            call.resolve(snapshot(pending));
        });
    }

    private static String fingerprint(String token) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.US_ASCII));
            return Base64.encodeToString(digest, Base64.NO_WRAP);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static JSObject snapshot(SharedPreferences pending) {
        JSObject result = new JSObject();
        result.put("revision", pending.getLong(REVISION, 0));
        String token = pending.getString(ACTIVE, null);
        if (token != null) result.put("token", token);
        return result;
    }
}
