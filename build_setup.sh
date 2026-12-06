#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
npm ci
npm run build:android:local

if [[ "${1:-}" == "--build-apk" || "${1:-}" == "--apk" ]]; then
    bash ./android/gradlew -p android assembleDebug
fi
