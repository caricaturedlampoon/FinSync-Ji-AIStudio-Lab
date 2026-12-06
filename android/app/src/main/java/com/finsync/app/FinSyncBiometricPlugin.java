package com.finsync.app;

import android.app.KeyguardManager;
import android.content.Context;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "FinSyncBiometric")
public class FinSyncBiometricPlugin extends Plugin {

    private static final class AvailabilityInfo {
        final boolean available;
        final boolean biometricEnrolled;
        final boolean deviceCredentialAvailable;
        final int statusCode;
        final String reason;

        AvailabilityInfo(
            boolean available,
            boolean biometricEnrolled,
            boolean deviceCredentialAvailable,
            int statusCode,
            String reason
        ) {
            this.available = available;
            this.biometricEnrolled = biometricEnrolled;
            this.deviceCredentialAvailable = deviceCredentialAvailable;
            this.statusCode = statusCode;
            this.reason = reason;
        }
    }

    private AvailabilityInfo evaluateAvailability() {
        Context context = getContext();
        if (context == null) {
            return new AvailabilityInfo(false, false, false, BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE, "Context unavailable");
        }

        BiometricManager biometricManager = BiometricManager.from(context);
        KeyguardManager keyguardManager = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
        boolean deviceCredentialAvailable = keyguardManager != null && keyguardManager.isDeviceSecure();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            int combinedAuthenticators = BiometricManager.Authenticators.BIOMETRIC_STRONG
                | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
            int combinedStatus = biometricManager.canAuthenticate(combinedAuthenticators);
            int strongBioStatus = biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG);
            boolean bioEnrolled = strongBioStatus == BiometricManager.BIOMETRIC_SUCCESS;
            boolean available = combinedStatus == BiometricManager.BIOMETRIC_SUCCESS;
            String reason = describeBiometricStatus(combinedStatus, deviceCredentialAvailable);
            return new AvailabilityInfo(available, bioEnrolled, deviceCredentialAvailable, combinedStatus, reason);
        }

        // Android 7 - 10 (API 24-29): BIOMETRIC_STRONG | DEVICE_CREDENTIAL is unsupported in BiometricManager/PromptInfo.
        int weakBioStatus = biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK);
        boolean bioEnrolled = weakBioStatus == BiometricManager.BIOMETRIC_SUCCESS;
        boolean available = bioEnrolled || deviceCredentialAvailable;
        int effectiveStatus = bioEnrolled
            ? BiometricManager.BIOMETRIC_SUCCESS
            : (deviceCredentialAvailable ? BiometricManager.BIOMETRIC_SUCCESS : weakBioStatus);
        String reason = describeBiometricStatus(effectiveStatus, deviceCredentialAvailable);
        return new AvailabilityInfo(available, bioEnrolled, deviceCredentialAvailable, effectiveStatus, reason);
    }

    private String describeBiometricStatus(int status, boolean deviceCredentialAvailable) {
        switch (status) {
            case BiometricManager.BIOMETRIC_SUCCESS:
                return "";
            case BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE:
                return deviceCredentialAvailable ? "" : "No biometric hardware or screen lock configured on this device.";
            case BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE:
                return "Biometric hardware is currently unavailable.";
            case BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED:
                return deviceCredentialAvailable
                    ? ""
                    : "No fingerprint, face, or device screen lock is enrolled on this device.";
            case BiometricManager.BIOMETRIC_ERROR_SECURITY_UPDATE_REQUIRED:
                return "A system security update is required before biometrics can be used.";
            case BiometricManager.BIOMETRIC_ERROR_UNSUPPORTED:
                return "Biometric authentication is not supported in this configuration.";
            default:
                return "Device authentication is unavailable.";
        }
    }

    @SuppressWarnings("deprecation")
    private BiometricPrompt.PromptInfo buildPromptInfo(String title, String subtitle) {
        BiometricPrompt.PromptInfo.Builder builder = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle(subtitle);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            builder.setAllowedAuthenticators(
                BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL
            );
        } else {
            // Supported API < 30 path allowing biometric + device PIN/pattern fallback without IllegalArgumentException
            builder.setDeviceCredentialAllowed(true);
        }
        return builder.build();
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        AvailabilityInfo info = evaluateAvailability();
        JSObject ret = new JSObject();
        ret.put("available", info.available);
        ret.put("enrolled", info.biometricEnrolled || info.deviceCredentialAvailable);
        ret.put("biometricEnrolled", info.biometricEnrolled);
        ret.put("deviceCredentialAvailable", info.deviceCredentialAvailable);
        ret.put("statusCode", info.statusCode);
        if (!info.reason.isEmpty()) {
            ret.put("reason", info.reason);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void authenticate(PluginCall call) {
        String title = call.getString("title", "FinSync Biometric Vault");
        String subtitle = call.getString("subtitle", "Authenticate using Fingerprint, Face, or Device PIN");

        if (!(getActivity() instanceof FragmentActivity)) {
            call.reject("Activity is not a FragmentActivity");
            return;
        }

        AvailabilityInfo availability = evaluateAvailability();
        if (!availability.available) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            ret.put("unavailable", true);
            ret.put("cancelled", false);
            ret.put("errorCode", availability.statusCode);
            ret.put(
                "error",
                availability.reason.isEmpty()
                    ? "No biometric or device screen lock is configured on this device."
                    : availability.reason
            );
            call.resolve(ret);
            return;
        }

        FragmentActivity activity = (FragmentActivity) getActivity();
        if (activity.isFinishing() || activity.isDestroyed()) {
            JSObject ret = new JSObject();
            ret.put("success", false);
            ret.put("unavailable", true);
            ret.put("error", "Activity is no longer active.");
            call.resolve(ret);
            return;
        }

        Executor executor = ContextCompat.getMainExecutor(getContext());
        AtomicBoolean settled = new AtomicBoolean(false);

        activity.runOnUiThread(() -> {
            BiometricPrompt.AuthenticationCallback callback = new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationError(int errorCode, @NonNull CharSequence errString) {
                    super.onAuthenticationError(errorCode, errString);
                    if (!settled.compareAndSet(false, true)) return;

                    boolean cancelled = errorCode == BiometricPrompt.ERROR_USER_CANCELED
                        || errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
                        || errorCode == BiometricPrompt.ERROR_CANCELED;
                    boolean lockedOut = errorCode == BiometricPrompt.ERROR_LOCKOUT
                        || errorCode == BiometricPrompt.ERROR_LOCKOUT_PERMANENT;
                    boolean unavailable = errorCode == BiometricPrompt.ERROR_NO_BIOMETRICS
                        || errorCode == BiometricPrompt.ERROR_HW_NOT_PRESENT
                        || errorCode == BiometricPrompt.ERROR_HW_UNAVAILABLE
                        || errorCode == BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL;

                    JSObject ret = new JSObject();
                    ret.put("success", false);
                    ret.put("cancelled", cancelled);
                    ret.put("lockedOut", lockedOut);
                    ret.put("unavailable", unavailable);
                    ret.put("errorCode", errorCode);
                    ret.put("error", errString != null ? errString.toString() : "Biometric verification was not completed.");
                    call.resolve(ret);
                }

                @Override
                public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult result) {
                    super.onAuthenticationSucceeded(result);
                    if (!settled.compareAndSet(false, true)) return;
                    JSObject ret = new JSObject();
                    ret.put("success", true);
                    call.resolve(ret);
                }

                @Override
                public void onAuthenticationFailed() {
                    super.onAuthenticationFailed();
                    // Allow user retry inside the system prompt until success, cancel, or lockout error.
                }
            };

            try {
                BiometricPrompt biometricPrompt = new BiometricPrompt(activity, executor, callback);
                BiometricPrompt.PromptInfo promptInfo = buildPromptInfo(title, subtitle);
                biometricPrompt.authenticate(promptInfo);
            } catch (Exception e) {
                if (!settled.compareAndSet(false, true)) return;
                JSObject ret = new JSObject();
                ret.put("success", false);
                ret.put("unavailable", true);
                ret.put("error", e.getMessage() != null ? e.getMessage() : "Unable to start biometric prompt.");
                call.resolve(ret);
            }
        });
    }
}
