package com.finsync.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.AtomicFile;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.PermissionState;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "FileOpener", permissions = {
    @Permission(alias = "legacyStorage", strings = { android.Manifest.permission.WRITE_EXTERNAL_STORAGE })
})
public class FileOpenerPlugin extends Plugin {

    private static final String TAG = "FileOpenerPlugin";

    private static final Object PRINT_LOCK = new Object();
    private static long lastPrintTimestamp = 0L;
    private static String lastPrintTitle = "";

    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && getPermissionState("legacyStorage") != PermissionState.GRANTED) {
            requestPermissionForAlias("legacyStorage", call, "legacyStorageResult");
            return;
        }
        writeToDownloads(call);
    }

    @PermissionCallback
    private void legacyStorageResult(PluginCall call) {
        if (getPermissionState("legacyStorage") == PermissionState.GRANTED) writeToDownloads(call);
        else call.reject("Storage permission is required to save to Downloads on this Android version.");
    }

    private void writeToDownloads(PluginCall call) {
        String rawFilename = call.getString("filename");
        String base64Data = call.getString("base64Data");
        String mimeType = call.getString("mimeType");
        String rawSubfolder = call.getString("subfolder");

        if (rawFilename == null || rawFilename.trim().isEmpty()) {
            call.reject("Filename is required");
            return;
        }
        if (base64Data == null || base64Data.trim().isEmpty()) {
            call.reject("base64Data is required");
            return;
        }
        if (mimeType == null || mimeType.trim().isEmpty()) {
            mimeType = "application/octet-stream";
        }

        String safeFilename = new File(rawFilename).getName().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (safeFilename.startsWith(".")) {
            safeFilename = safeFilename.substring(1);
        }
        if (safeFilename.isEmpty()) {
            safeFilename = "finsync_export.bin";
        }

        String safeSubfolder = null;
        if (rawSubfolder != null && !rawSubfolder.trim().isEmpty()) {
            String cleaned = rawSubfolder.trim().replaceAll("[^a-zA-Z0-9 _-]", "_");
            while (cleaned.startsWith(".") || cleaned.startsWith("_")) {
                cleaned = cleaned.substring(1);
            }
            cleaned = cleaned.trim();
            if (!cleaned.isEmpty()) {
                safeSubfolder = cleaned;
            }
        }

        try {
            byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
            Uri savedUri = null;
            String savedPath = null;
            Context context = getContext();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = context.getContentResolver();
                try {
                    String relativePath = safeSubfolder != null
                        ? (Environment.DIRECTORY_DOWNLOADS + File.separator + safeSubfolder)
                        : Environment.DIRECTORY_DOWNLOADS;
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeFilename);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                    savedUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (savedUri == null) throw new java.io.IOException("Downloads did not create the file.");
                    try (OutputStream os = resolver.openOutputStream(savedUri)) {
                        if (os == null) throw new java.io.IOException("Downloads did not open the file for writing.");
                        os.write(bytes);
                    }
                    values.clear();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    if (resolver.update(savedUri, values, null, null) != 1) {
                        throw new java.io.IOException("Downloads did not finalize the file.");
                    }
                    savedPath = relativePath + File.separator + safeFilename;
                } catch (Exception qEx) {
                    if (savedUri != null) {
                        try { resolver.delete(savedUri, null, null); } catch (Exception cleanupError) {
                            Log.w(TAG, "Could not remove an incomplete download.", cleanupError);
                        }
                    }
                    throw qEx;
                }
            } else {
                File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                File targetDir = safeSubfolder != null ? new File(downloadsDir, safeSubfolder) : downloadsDir;
                if (!targetDir.exists()) {
                    targetDir.mkdirs();
                }
                File destFile = new File(targetDir, safeFilename);
                String canonicalDir = downloadsDir.getCanonicalPath();
                String canonicalDest = destFile.getCanonicalPath();
                if (!canonicalDest.startsWith(canonicalDir + File.separator)) {
                    throw new SecurityException("Resolved destination escapes Downloads directory");
                }
                AtomicFile file = new AtomicFile(destFile);
                FileOutputStream fos = file.startWrite();
                try {
                    fos.write(bytes);
                    file.finishWrite(fos);
                } catch (Exception writeError) {
                    file.failWrite(fos);
                    throw writeError;
                }
                if (!destFile.isFile() || destFile.length() != bytes.length) {
                    throw new java.io.IOException("Downloads did not persist the complete file.");
                }
                savedPath = destFile.getAbsolutePath();
                try {
                    savedUri = FileProvider.getUriForFile(
                        context,
                        context.getPackageName() + ".fileprovider",
                        destFile
                    );
                } catch (Exception fpEx) {
                    savedUri = Uri.fromFile(destFile);
                }
                MediaScannerConnection.scanFile(
                    context,
                    new String[]{savedPath},
                    new String[]{mimeType},
                    null
                );
            }

            JSObject ret = new JSObject();
            ret.put("success", true);
            ret.put("fileUri", savedUri != null ? savedUri.toString() : "");
            ret.put("path", savedPath != null ? savedPath : "");
            call.resolve(ret);
        } catch (Exception e) {
            Log.e(TAG, "Error saving file to Downloads: " + e.getMessage(), e);
            call.reject("Error saving file to Downloads: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void pickBackupFile(PluginCall call) {
        Context context = getContext();
        if (context == null || getActivity() == null) {
            call.reject("Activity unavailable for backup selection");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        // Keep the filter broad enough for older/generic providers while the
        // MIME hints still prioritize known FinSync backup representations.
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
            "application/octet-stream", "application/x-finsync-backup", "application/json", "text/plain"
        });
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // Providers may ignore this hint; selection remains provider-controlled.
            intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                Uri.parse("content://com.android.externalstorage.documents/document/primary%3ADownload%2FFinSync%20Backups"));
        }
        try {
            startActivityForResult(call, intent, "handleBackupFilePickerResult");
        } catch (Exception error) {
            call.reject("Unable to open the Android backup document picker: " + error.getMessage(), error);
        }
    }

    @ActivityCallback
    private void handleBackupFilePickerResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }
        Uri uri = result.getData().getData();
        try {
            int takeFlags = result.getData().getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            if (takeFlags != 0) {
                try {
                    @SuppressWarnings("WrongConstant")
                    int modeFlags = takeFlags;
                    getContext().getContentResolver().takePersistableUriPermission(uri, modeFlags);
                } catch (SecurityException ignored) { }
            }
            String filename = uri.getLastPathSegment() == null ? "FinSync_Backup.finsync.enc" : uri.getLastPathSegment();
            try (Cursor cursor = getContext().getContentResolver().query(uri,
                new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (index >= 0 && cursor.getString(index) != null) filename = cursor.getString(index);
                }
            }
            try (InputStream input = getContext().getContentResolver().openInputStream(uri);
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                if (input == null) throw new java.io.IOException("Selected document could not be opened");
                byte[] buffer = new byte[8192];
                int read;
                while ((read = input.read(buffer)) != -1) output.write(buffer, 0, read);
                JSObject selected = new JSObject();
                selected.put("filename", filename);
                selected.put("content", output.toString(StandardCharsets.UTF_8.name()));
                call.resolve(selected);
            }
        } catch (Exception error) {
            call.reject("Unable to read the selected backup document: " + error.getMessage(), error);
        }
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String fileUriStr = call.getString("fileUri");
        if (fileUriStr == null) {
            fileUriStr = call.getString("filePath");
        }
        String mimeType = call.getString("mimeType");
        if (mimeType == null || mimeType.trim().isEmpty()) {
            mimeType = "application/pdf";
        }

        if (fileUriStr == null || fileUriStr.trim().isEmpty()) {
            call.reject("File path or URI must be provided");
            return;
        }

        try {
            Uri contentUri;
            if (fileUriStr.startsWith("content://")) {
                contentUri = Uri.parse(fileUriStr);
            } else {
                String cleanPath = fileUriStr;
                if (cleanPath.startsWith("file://")) {
                    cleanPath = Uri.parse(cleanPath).getPath();
                }
                File file = new File(cleanPath);
                contentUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    file
                );
            }

            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(contentUri, mimeType);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            Intent chooser = Intent.createChooser(intent, "Open Report");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            try {
                if (getActivity() != null) {
                    getActivity().startActivity(chooser);
                } else {
                    getContext().startActivity(chooser);
                }
            } catch (android.content.ActivityNotFoundException anf) {
                Log.w(TAG, "No activity found to view mimeType " + mimeType + ", fallback to generic share/view intent");
                Intent sendIntent = new Intent(Intent.ACTION_SEND);
                sendIntent.setType(mimeType);
                sendIntent.putExtra(Intent.EXTRA_STREAM, contentUri);
                sendIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                sendIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                Intent shareChooser = Intent.createChooser(sendIntent, "Share or View Report");
                shareChooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                shareChooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                if (getActivity() != null) {
                    getActivity().startActivity(shareChooser);
                } else {
                    getContext().startActivity(shareChooser);
                }
            }
            call.resolve();
        } catch (Exception e) {
            Log.e(TAG, "Error opening file: " + e.getMessage(), e);
            call.reject("Unable to open file: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void printHtml(PluginCall call) {
        String rawTitle = call.getString("title");
        String html = call.getString("html");
        String title = (rawTitle == null || rawTitle.trim().isEmpty())
            ? "FinSync Financial Dossier"
            : rawTitle.trim();

        if (html == null || html.trim().isEmpty()) {
            call.reject("HTML content is required for printing");
            return;
        }

        synchronized (PRINT_LOCK) {
            long now = System.currentTimeMillis();
            if (title.equals(lastPrintTitle) && (now - lastPrintTimestamp < 3000L)) {
                Log.w(TAG, "Duplicate print prevented (print lock): duplicate call for " + title);
                call.resolve();
                return;
            }
            lastPrintTitle = title;
            lastPrintTimestamp = now;
        }

        final String jobTitle = title;
        final String htmlContent = html;

        final android.app.Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity context not available");
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                android.webkit.WebView printWebView = new android.webkit.WebView(activity);
                printWebView.getSettings().setJavaScriptEnabled(false);
                printWebView.getSettings().setAllowFileAccess(false);
                printWebView.getSettings().setAllowContentAccess(false);
                printWebView.setWebViewClient(new android.webkit.WebViewClient() {
                    @Override
                    public void onPageFinished(android.webkit.WebView view, String url) {
                        try {
                            if (activity.isFinishing() || activity.isDestroyed()) {
                                call.reject("Activity closed before print could start");
                                return;
                            }
                            android.print.PrintManager printManager = (android.print.PrintManager) activity.getSystemService(Context.PRINT_SERVICE);
                            if (printManager != null) {
                                android.print.PrintDocumentAdapter printAdapter = printWebView.createPrintDocumentAdapter(jobTitle);
                                android.print.PrintAttributes printAttributes = new android.print.PrintAttributes.Builder()
                                    .setMediaSize(android.print.PrintAttributes.MediaSize.ISO_A4)
                                    .setColorMode(android.print.PrintAttributes.COLOR_MODE_COLOR)
                                    .setMinMargins(android.print.PrintAttributes.Margins.NO_MARGINS)
                                    .build();
                                printManager.print(jobTitle, printAdapter, printAttributes);
                                call.resolve();
                            } else {
                                call.reject("PrintManager service not available on device");
                            }
                        } catch (Exception printEx) {
                            Log.e(TAG, "Error initiating print job: " + printEx.getMessage(), printEx);
                            call.reject("Print failed: " + printEx.getMessage(), printEx);
                        }
                    }
                });
                printWebView.loadDataWithBaseURL("https://localhost/", htmlContent, "text/html", "UTF-8", null);
            } catch (Exception e) {
                Log.e(TAG, "Error creating print WebView: " + e.getMessage(), e);
                call.reject("Failed to initialize print: " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void setAppSurface(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (getActivity() instanceof MainActivity activity) {
                activity.setAppSurface(call.getString("theme", "light"));
            }
            call.resolve();
        });
    }

    private boolean isAllowedExternalScheme(Uri uri) {
        if (uri == null || uri.getScheme() == null) return false;
        String scheme = uri.getScheme().toLowerCase(java.util.Locale.US);
        return "whatsapp".equals(scheme)
            || "https".equals(scheme)
            || "sms".equals(scheme)
            || "smsto".equals(scheme);
    }

    private boolean tryStartExternalUri(Context context, Uri uri) {
        if (!isAllowedExternalScheme(uri)) {
            return false;
        }
        String scheme = uri.getScheme().toLowerCase(java.util.Locale.US);
        String action = ("sms".equals(scheme) || "smsto".equals(scheme))
            ? Intent.ACTION_SENDTO
            : Intent.ACTION_VIEW;
        Intent intent = new Intent(action, uri);
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        if (getActivity() == null) {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        }
        try {
            if (getActivity() != null) {
                getActivity().startActivity(intent);
            } else {
                context.startActivity(intent);
            }
            return true;
        } catch (android.content.ActivityNotFoundException | SecurityException ex) {
            return false;
        }
    }

    @PluginMethod
    public void openExternalUrl(PluginCall call) {
        String urlStr = call.getString("url");
        String fallbackUrlStr = call.getString("fallbackUrl");
        if (urlStr == null || urlStr.trim().isEmpty()) {
            call.reject("External URL is required");
            return;
        }

        Uri primaryUri = Uri.parse(urlStr.trim());
        if (!isAllowedExternalScheme(primaryUri)) {
            call.reject("Unsupported external URL scheme");
            return;
        }

        Context context = getActivity() != null ? getActivity() : getContext();
        if (tryStartExternalUri(context, primaryUri)) {
            JSObject ret = new JSObject();
            ret.put("opened", true);
            ret.put("usedFallback", false);
            call.resolve(ret);
            return;
        }

        if (fallbackUrlStr != null && !fallbackUrlStr.trim().isEmpty()) {
            Uri fallbackUri = Uri.parse(fallbackUrlStr.trim());
            if (isAllowedExternalScheme(fallbackUri) && tryStartExternalUri(context, fallbackUri)) {
                JSObject ret = new JSObject();
                ret.put("opened", true);
                ret.put("usedFallback", true);
                call.resolve(ret);
                return;
            }
        }

        JSObject ret = new JSObject();
        ret.put("opened", false);
        ret.put("usedFallback", false);
        call.resolve(ret);
    }
}
