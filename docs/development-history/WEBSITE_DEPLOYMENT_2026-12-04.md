# Website deployment evidence — 4 December 2026

Frozen-source command: `npm.cmd run build:web`

Hosting command: `.\node_modules\.bin\firebase.cmd deploy --only hosting:group-web --config firebase.web.json --project finsync-d4d73 --non-interactive`

Project: `finsync-d4d73`; Hosting target/site: `group-web` / `finsyncji`.

Output: 27 files, 1,924,620 bytes.

| File | Bytes | SHA-256 |
|---|---:|---|
| `.well-known/assetlinks.json` | 323 | `09f98b803b4df158312c7f15e90eaa9077381bf98d95241be23b376f7a216cd3` |
| `assets/brand-logo.png` | 60569 | `2d3984bdf1d0725afd2ba492bdf9407f900c0e1017cda01a435c2949f4863a5e` |
| `assets/browserAccountDeletionLock-Bhx6sBZp.js` | 313665 | `7328eb36e05f0cee4cc2ecd5a65a01896b1c0aabe90d3c90d87d57c0f1e5f036` |
| `assets/BrowserAccountDeletionPanel-D3gszPNs.js` | 8846 | `064520597caaa5688f38428fe4590faeaf37035c2bdfaf9c770ee2bff16c0427` |
| `assets/index-CdjumQfZ.js` | 120270 | `760f2ac3922e2209c63d7fe9d792a9215d3630125b6bccaa5bd401a5139c8e56` |
| `assets/index-CU30-u8c.css` | 110174 | `a353ca31dba42807272a71e672ff44f1c08196c29f4ae27eda64a00ea06b8abc` |
| `assets/SplitAppRoot-Cpqk86vG.js` | 448643 | `24e21d3a0e931e8bd6e1b2832a4965e2302f15178143ab09a8be537a751e8a92` |
| `assets/vendor-firebase-BkLnL0Yd.js` | 585247 | `7d938169d4b1d9c9f0c9c2d5a3356956f8e320260adcf5f9af0b3c57ce859c11` |
| `assets/vendor-react-Cy0_spfs.js` | 142919 | `cfdee08b7cf0cee05c7c8e175c7ee2d82a961fee12e1761a597399c0cd6ae593` |
| `assets/web-BGziuqbf.js` | 8850 | `d233968d843d43406f2b39dd7d261104cc049e2b6269bcdcbef8a471d20b9796` |
| `assets/web-Br2QKdkV.js` | 4604 | `1344c6b18f408a08f200653a1bc652f49424e45aab1809df618f6bcbf3fa8fcb` |
| `assets/web-CHXFz3Wi.js` | 421 | `aaa54240cf22f716428caae7ab5e7aa01ecba889957578cc38b5f7a63d63eeea` |
| `assets/web-CrWqU02Z.js` | 902 | `846df05b19c4da8555fa9affe9794b4c04df1f00b244b39a786b07be48bad509` |
| `assets/web-fUB3NGnG.js` | 179 | `4a283c67b523a10fabe953a7b4699aaeeebd2c5002959890e69102ae39745da5` |
| `assets/workbox-window.prod.es5-BBnX5xw4.js` | 5748 | `cadd21be4a88598a4dec91a26a025df0a5790ff6baec54a884e401c3f5c95557` |
| `finsync-firebase-environment.json` | 50 | `a00ad9ef21d3a4f0a58596a6c0953986dac4ff45d0aa5576a3d5a1f9ae2dd633` |
| `google7f80aca0bb593cec.html` | 53 | `da0054e1bbb99af57cce396a9fb91eb3346e5214ebc564677878d2ab8c712e3c` |
| `icon.svg` | 19677 | `3a04f29b89b351e709455485fb1e95bcbc815eed3b78f18cef26fe703b7604e6` |
| `index.html` | 3378 | `060d382d6b81f991ffbae2ed745c01a1e3d32e311db1918f12f39ad02e97d47d` |
| `llms.txt` | 1104 | `4434ea560d23048003e4ba7fc7750337ccde5e2f888df88d31e979e58e314957` |
| `manifest.webmanifest` | 447 | `0114419a47b9ed9607b499ccf485e6d2ab22f0c9da3afc3bc483e611a0bcb8dc` |
| `pwa-192x192.png` | 9246 | `d6b20b9f9ec3e0d44344eac053114ff29e26b79e27118d874e47c57d1be9491e` |
| `pwa-512x512.png` | 54409 | `2066674cdfb8130833f4dca1b30e25bef4fde9c98cc198789e5a6e9fcf9923d1` |
| `robots.txt` | 217 | `aa4cd35d01db4e484cb7b6833f9fcb39adaadd1da808d10361f7a18030f290b8` |
| `sitemap.xml` | 754 | `e3cfe6301efa219fab44977b751c0c0e7b61bd8831d85981849cda546e07de1c` |
| `sw.js` | 2062 | `f3e7022b631f8620f57a65eb0c24a8cd857bb297193e6f34770536cca4e86ee2` |
| `workbox-15d4b42e.js` | 21863 | `0dc92a32c36580ddc051b4bcd570d0371fd124c4699b6e992ed4a6be31a2d7b9` |

Post-deploy cache-bypassed comparison: 27/27 files HTTP 200 and byte-for-byte SHA-256 matches. Public route HTTP/resource checks passed for `/`, `/help`, `/privacy`, `/terms`, `/split`, `/split/join`, `/join`, `/delete-account`, `/privacy-policy`, and `/terms-of-service`. Actual visual browser rendering was not completed because the Windows Computer Use helper could not determine the current Chrome URL safely; the discontinued browser-test programme was not resumed.
