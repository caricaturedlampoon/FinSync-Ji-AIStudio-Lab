package com.finsync.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.ContactsContract;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.PluginMethod;

/** Phone-specific system picker; selected contacts only, with no directory permission. */
@CapacitorPlugin(name = "FinSyncContacts")
public class FinSyncContactsPlugin extends Plugin {
    @PluginMethod public void isAvailable(PluginCall call) {
        JSObject result = new JSObject();
        result.put("available", getContext() != null && createPickerIntent(getActivity().getPackageManager()) != null);
        call.resolve(result);
    }

    @PluginMethod public void pickContact(PluginCall call) { launchPicker(call, "handleContactPickerResult"); }

    // Kept batch-shaped for the shared duplicate/matching layer; Android's picker is single-select.
    @PluginMethod public void pickContacts(PluginCall call) { launchPicker(call, "handleContactsPickerResult"); }

    private Intent createPickerIntent(PackageManager packageManager) {
        Intent intent = new Intent(Intent.ACTION_PICK, ContactsContract.CommonDataKinds.Phone.CONTENT_URI);
        return packageManager != null && intent.resolveActivity(packageManager) != null ? intent : null;
    }

    private void launchPicker(PluginCall call, String callback) {
        Activity activity = getActivity();
        if (activity == null || activity.isFinishing() || activity.isDestroyed()) { call.reject("Activity unavailable for contact selection"); return; }
        Intent intent = createPickerIntent(activity.getPackageManager());
        if (intent == null) { call.reject("No compatible system contacts picker is available on this device"); return; }
        try { startActivityForResult(call, intent, callback); }
        catch (ActivityNotFoundException | SecurityException error) { call.reject("Unable to launch system contact picker: " + error.getMessage(), error); }
    }

    @ActivityCallback private void handleContactPickerResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = selectedUri(result);
        if (uri == null) { JSObject cancelled = new JSObject(); cancelled.put("cancelled", true); call.resolve(cancelled); return; }
        try { call.resolve(readContact(uri)); }
        catch (Exception error) { call.reject("Failed to read selected contact: " + error.getMessage(), error); }
    }

    @ActivityCallback private void handleContactsPickerResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSArray contacts = new JSArray();
        Uri uri = selectedUri(result);
        if (uri != null) {
            try { contacts.put(readContact(uri)); }
            catch (Exception error) { call.reject("Failed to read selected contact: " + error.getMessage(), error); return; }
        }
        JSObject response = new JSObject(); response.put("contacts", contacts); call.resolve(response);
    }

    private Uri selectedUri(ActivityResult result) {
        return result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null ? result.getData().getData() : null;
    }

    private String stableContactId(String providerId) {
        String androidId = Settings.Secure.getString(getContext().getContentResolver(), Settings.Secure.ANDROID_ID);
        return androidId != null && !androidId.trim().isEmpty() && providerId != null && !providerId.trim().isEmpty() ? "android:" + androidId.trim() + ":" + providerId.trim() : "";
    }

    private JSObject readContact(Uri contactUri) {
        String name = "", phone = "";
        String providerId = contactUri.getLastPathSegment() == null ? "" : contactUri.getLastPathSegment();
        ContentResolver resolver = getContext().getContentResolver();
        try (Cursor cursor = resolver.query(contactUri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int id = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.CONTACT_ID);
                if (id < 0) id = cursor.getColumnIndex(ContactsContract.Contacts._ID);
                if (id >= 0 && cursor.getString(id) != null) providerId = cursor.getString(id);
                int nameIndex = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME);
                if (nameIndex < 0) nameIndex = cursor.getColumnIndex(ContactsContract.Contacts.DISPLAY_NAME);
                if (nameIndex >= 0 && cursor.getString(nameIndex) != null) name = cursor.getString(nameIndex).trim();
                int phoneIndex = cursor.getColumnIndex(ContactsContract.CommonDataKinds.Phone.NUMBER);
                if (phoneIndex >= 0 && cursor.getString(phoneIndex) != null) phone = cursor.getString(phoneIndex).trim();
                if (phone.isEmpty()) { int data = cursor.getColumnIndex(ContactsContract.Data.DATA1); if (data >= 0 && cursor.getString(data) != null) phone = cursor.getString(data).trim(); }
            }
        }
        if (phone.isEmpty()) throw new IllegalStateException("Selected contact has no phone number");
        JSObject result = new JSObject(); result.put("name", name.isEmpty() ? phone : name); result.put("phone", phone); result.put("contactId", stableContactId(providerId)); return result;
    }
}
