# FinSync Ji invitation hosting

`firebase.hosting.json` targets the default Hosting site `finsync-d4d73` under Firebase project `finsync-d4d73`. It serves the invitation fallback on `/join` and `/split/join`, with or without a trailing slash. New shares continue to use `https://finsync-d4d73.firebaseapp.com/join?token=…`. The app also accepts the same paths on `https://finsyncji.web.app`. The canonical fallback offers Join on Web and carries a valid token or joining code to `https://finsyncji.web.app/split/join`; the install path still asks the recipient to reopen the original invitation.

The canonical association and fallback are deployed through `firebase.hosting.json` to site `finsync-d4d73`. The separate Group Expenses website is deployed through `firebase.web.json` and Hosting target `group-web` (site `finsyncji`). Deploying only `group-web` cannot fix `finsync-d4d73.firebaseapp.com`. Check the exact project, site, and diff before any separately authorized deployment.

The fallback page links to the Google Play listing for `com.finsync.app`. The public listing returned HTTP 404 during the audit. A public listing is required for the install button to work. The recipient returns to the original message and taps the same invitation after installation. Opening the app from Google Play does not automatically transfer the invitation. The install URL carries no invitation token.

The production association in `public/.well-known/assetlinks.json` contains the supplied Play App Signing certificate for `com.finsync.app`. The web build copies that same file to the `group-web` output. Publish that statement on each Android invitation host while preserving the website app and invitation routes. Do not add the debug certificate to either production domain without explicit approval.

| Installed build | Certificate SHA-256 |
| --- | --- |
| Android Studio debug APK built in this workspace | `C0:24:43:C8:C5:56:74:2F:36:F2:DF:8D:AF:42:15:52:AD:9F:8D:76:44:71:A9:BE:F2:56:91:FE:2F:6F:99:48` |
| Locally signed release APK | This project has no release signing configuration or signed release APK in its build outputs. Run `apksigner verify --print-certs <signed-release.apk>` against the exact APK distributed to users. |
| Google Play, including closed testing | `03:C8:36:D3:F0:6C:E3:57:0E:1A:95:C8:19:93:E5:14:BA:8D:E7:CA:FD:66:24:58:F4:A3:A6:C6:2B:03:F3:D9`, supplied from **App signing key certificate** in Play Console. |

The separate `assetlinks.debug.json` contains the verified certificate from the workspace debug APK for test hosting. An explicit package-targeted Android intent can exercise debug routing without changing the production domain association.

After the approved production association is published, verify that both `/join` and `/.well-known/assetlinks.json` return HTTP 200 directly. Check that the latter is JSON and that Android reports the domain as verified for the signed installation. Then tap a test invitation from WhatsApp with the app closed and again with it open. [Android App Links verification](https://developer.android.com/training/app-links/verify-applinks)
