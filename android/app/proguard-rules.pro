# Capacitor Android supplies consumer rules for plugin classes, JS methods,
# private activity/permission callbacks, and runtime annotations. Keep only
# FinSync's named bridge entry points and attributes here.
-keepattributes Signature, InnerClasses, EnclosingMethod, RuntimeVisibleAnnotations, RuntimeVisibleParameterAnnotations

-keep class com.finsync.app.FinSyncContactsPlugin { *; }
-keep class com.finsync.app.FinSyncGooglePlugin { *; }
-keep class com.finsync.app.FileOpenerPlugin { *; }
-keep class com.finsync.app.InvitationInboxPlugin { *; }
-keep class com.finsync.app.FinSyncBiometricPlugin { *; }
-keep class com.finsync.app.FinSyncInsetsPlugin { *; }
-keep class com.finsync.app.FinSyncAppResetPlugin { *; }

# WebView JavaScript interface methods are called by name.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}

# Preserve line number information for debugging stack traces
-keepattributes SourceFile,LineNumberTable
