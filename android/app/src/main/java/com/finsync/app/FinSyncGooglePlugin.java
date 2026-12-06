package com.finsync.app;

import android.accounts.Account;
import android.app.Activity;
import android.app.PendingIntent;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import androidx.credentials.ClearCredentialStateRequest;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.ClearCredentialException;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.auth.api.identity.AuthorizationClient;
import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.ClearTokenRequest;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.util.Collections;

@CapacitorPlugin(name = "FinSyncGoogle")
public class FinSyncGooglePlugin extends Plugin {
    private static final String DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
    private ActivityResultLauncher<IntentSenderRequest> authorizationLauncher;
    private PluginCall driveConsent;

    @Override
    public void load() {
        authorizationLauncher = getActivity().getActivityResultRegistry().register(
            "finsync.google.drive", new ActivityResultContracts.StartIntentSenderForResult(),
            this::handleAuthorizationResult
        );
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        String clientId = call.getString("webClientId");
        if (clientId == null || clientId.trim().isEmpty()) {
            call.reject("The Google OAuth web client is missing.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(new GetSignInWithGoogleOption.Builder(clientId).build()).build();
            CredentialManager.create(getContext()).getCredentialAsync(getActivity(), request, null,
                ContextCompat.getMainExecutor(getContext()), new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override public void onResult(GetCredentialResponse response) {
                        Credential credential = response.getCredential();
                        if (!(credential instanceof CustomCredential) ||
                            !GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            call.reject("Google did not return an ID token.");
                            return;
                        }
                        try {
                            String token = GoogleIdTokenCredential.createFrom(credential.getData()).getIdToken();
                            call.resolve(new JSObject().put("idToken", token));
                        } catch (Exception error) {
                            call.reject("Google returned an invalid ID token.", error);
                        }
                    }

                    @Override public void onError(GetCredentialException error) {
                        if (error instanceof GetCredentialCancellationException) {
                            call.reject("Google sign-in was cancelled.", "auth/popup-closed-by-user");
                        } else {
                            call.reject("Google sign-in is unavailable. Check the account and OAuth configuration.", error);
                        }
                    }
                });
        });
    }

    @PluginMethod
    public void authorizeDrive(PluginCall call) {
        String email = call.getString("email");
        if (email == null || email.trim().isEmpty()) {
            call.reject("A verified Google account is required for Drive.");
            return;
        }
        getActivity().runOnUiThread(() -> {
            AuthorizationClient client = Identity.getAuthorizationClient(getActivity());
            AuthorizationRequest request = AuthorizationRequest.builder()
                .setAccount(new Account(email, "com.google"))
                .setRequestedScopes(Collections.singletonList(new Scope(DRIVE_SCOPE))).build();
            String expired = call.getString("expiredAccessToken");
            if (expired != null && !expired.trim().isEmpty()) {
                client.clearToken(ClearTokenRequest.builder().setToken(expired).build())
                    .addOnSuccessListener(ignored -> requestDriveAuthorization(client, request, call))
                    .addOnFailureListener(error -> call.reject("Could not refresh Google Drive authorization.", error));
            } else {
                requestDriveAuthorization(client, request, call);
            }
        });
    }

    private void requestDriveAuthorization(AuthorizationClient client, AuthorizationRequest request, PluginCall call) {
        client.authorize(request).addOnSuccessListener(result -> {
            if (!result.hasResolution()) {
                resolveDriveToken(call, result);
                return;
            }
            if (!Boolean.TRUE.equals(call.getBoolean("interactive", false))) {
                call.resolve();
                return;
            }
            PendingIntent resolution = result.getPendingIntent();
            if (resolution == null || driveConsent != null) {
                call.reject("Google Drive consent is unavailable or already open.");
                return;
            }
            driveConsent = call;
            try {
                authorizationLauncher.launch(new IntentSenderRequest.Builder(resolution.getIntentSender()).build());
            } catch (RuntimeException error) {
                driveConsent = null;
                call.reject("Could not open Google Drive consent.", error);
            }
        }).addOnFailureListener(error -> call.reject("Google Drive authorization failed.", error));
    }

    private void handleAuthorizationResult(ActivityResult result) {
        PluginCall call = driveConsent;
        driveConsent = null;
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            call.reject("Google Drive consent was cancelled.");
            return;
        }
        try {
            resolveDriveToken(call, Identity.getAuthorizationClient(getActivity())
                .getAuthorizationResultFromIntent(result.getData()));
        } catch (ApiException error) {
            call.reject("Google Drive consent could not be verified.", error);
        }
    }

    private void resolveDriveToken(PluginCall call, AuthorizationResult result) {
        if (result.getAccessToken() == null || !result.getGrantedScopes().contains(DRIVE_SCOPE)) {
            call.reject("Google Drive file access was not granted.");
            return;
        }
        call.resolve(new JSObject().put("accessToken", result.getAccessToken()));
    }

    @PluginMethod
    public void clearCredentialState(PluginCall call) {
        CredentialManager.create(getContext()).clearCredentialStateAsync(new ClearCredentialStateRequest(), null,
            ContextCompat.getMainExecutor(getContext()), new CredentialManagerCallback<Void, ClearCredentialException>() {
                @Override public void onResult(Void ignored) { call.resolve(); }
                @Override public void onError(ClearCredentialException error) {
                    call.reject("Could not clear the Google credential session.", error);
                }
            });
    }

    @Override
    protected void handleOnDestroy() {
        if (authorizationLauncher != null) authorizationLauncher.unregister();
    }
}
