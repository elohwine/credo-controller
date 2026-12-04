#!/usr/bin/env bash
# Build a signed release APK for the Credentis mobile app.
#
# Steps:
#   1. Resolve the public API URL: explicit NEXT_PUBLIC_API_URL, or the live SGK API on Render.
#      The iFacilities release does not talk to Fly.
#   2. Bump versionCode (+1) and versionName (patch) in android/app/build.gradle.
#   3. next build (static export to out/) with NEXT_PUBLIC_API_URL baked in.
#   4. npx cap sync android
#   5. ./gradlew assembleRelease (signing from android/keystore.properties or CREDENTIS_* env).
#   6. Print the APK path.
#
# Usage:
#   npm run android:release
#   NEXT_PUBLIC_API_URL=https://api.example.com npm run android:release   # explicit override
#   SKIP_VERSION_BUMP=1 npm run android:release                           # keep current versionCode/versionName
#   WEB_ONLY=1 npm run android:release                                    # publish screens only, no APK
#   MOBILE_RELEASE_TOKEN=... npm run android:release                      # upload to the API

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

GRADLE_FILE="android/app/build.gradle"

log() { printf '\n\033[1;36m[build-mobile]\033[0m %s\n' "$*"; }
die() { printf '\n\033[1;31m[build-mobile] %s\033[0m\n' "$*" >&2; exit 1; }

# ── 1. Resolve API URL ───────────────────────────────────────────────────────
API_URL="${NEXT_PUBLIC_API_URL:-https://ldk-ifacilities-api.onrender.com}"
log "Using API: $API_URL"
[[ "$API_URL" == https://* ]] || die "API URL must be https:// for the native build (got: $API_URL)"
case "$API_URL" in
  *localhost*|*127.0.0.1*) die "API URL must not be a loopback address (got: $API_URL)";;
esac
API_URL="${API_URL%/}"
export NEXT_PUBLIC_API_URL="$API_URL"

# Make sure the webview may navigate to this host (OpenID4VC links, QR fallbacks).
API_HOST="$(python3 -c 'import sys;from urllib.parse import urlparse;print(urlparse(sys.argv[1]).hostname)' "$API_URL")"
if ! grep -q "$API_HOST" capacitor.config.json && ! grep -q "\*\.${API_HOST#*.}" capacitor.config.json; then
  log "WARNING: $API_HOST is not covered by capacitor.config.json server.allowNavigation"
fi

# ── 2. Version bump ──────────────────────────────────────────────────────────
if [[ "${WEB_ONLY:-0}" == "1" ]]; then
  export SKIP_VERSION_BUMP=1
fi
if [[ "${SKIP_VERSION_BUMP:-0}" != "1" ]]; then
  CUR_CODE="$(grep -E '^\s*versionCode\s+[0-9]+' "$GRADLE_FILE" | head -1 | awk '{print $2}')"
  CUR_NAME="$(grep -E '^\s*versionName\s+"' "$GRADLE_FILE" | head -1 | sed -E 's/.*"([^"]+)".*/\1/')"
  NEW_CODE=$((CUR_CODE + 1))
  IFS='.' read -r MAJ MIN PAT _REST <<<"${CUR_NAME}.0.0"
  MAJ="${MAJ:-1}"; MIN="${MIN:-0}"; PAT="${PAT:-0}"
  [[ "$PAT" =~ ^[0-9]+$ ]] || PAT=0
  NEW_NAME="${MAJ}.${MIN}.$((PAT + 1))"
  sed -i -E "s/^(\s*versionCode\s+)[0-9]+/\1${NEW_CODE}/" "$GRADLE_FILE"
  sed -i -E "s/^(\s*versionName\s+)\"[^\"]+\"/\1\"${NEW_NAME}\"/" "$GRADLE_FILE"
  log "Version: ${CUR_NAME} (${CUR_CODE}) -> ${NEW_NAME} (${NEW_CODE})"
else
  NEW_CODE="$(grep -E '^\s*versionCode\s+[0-9]+' "$GRADLE_FILE" | head -1 | awk '{print $2}')"
  NEW_NAME="$(grep -E '^\s*versionName\s+"' "$GRADLE_FILE" | head -1 | sed -E 's/.*"([^"]+)".*/\1/')"
  log "Version unchanged: ${NEW_NAME} (${NEW_CODE})"
fi

# ── 3. Web build ─────────────────────────────────────────────────────────────
log "next build (NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL)"
rm -rf out .next
# A stray project copy under pages/ (node_modules, android, ...) would be compiled as pages and blow the heap.
for stray in pages/*/node_modules pages/*/android; do
  [[ -e "$stray" ]] && die "Unexpected '$stray' inside pages/. Move that folder out of pages/ before building."
done
NODE_ENV=production NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=4096}" npx next build --webpack

# Point the baked updater at this API, then publish the screens bundle.
python3 - "$API_URL" <<'PY'
import json, sys
api = sys.argv[1].rstrip("/")
path = "capacitor.config.json"
with open(path) as handle:
    cfg = json.load(handle)
plugins = cfg.setdefault("plugins", {})
updater = plugins.setdefault("CapacitorUpdater", {})
updater["autoUpdate"] = True
updater["appReadyTimeout"] = 30000
updater["updateUrl"] = api + "/api/mobile/release"
updater["statsUrl"] = ""
updater["channelUrl"] = ""
with open(path, "w") as handle:
    json.dump(cfg, handle, indent=2)
    handle.write("\n")
PY

WEB_ZIP="$(mktemp --suffix=-credentis-web.zip)"
python3 - "$HERE/out" "$WEB_ZIP" <<'PY'
import os, sys, zipfile
root, dest = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for dirpath, _, names in os.walk(root):
        for name in names:
            full = os.path.join(dirpath, name)
            archive.write(full, os.path.relpath(full, root))
PY

publish_web() {
  local current=""
  current="$(curl -fsS "$API_URL/api/mobile/release" | python3 -c 'import json,sys; print((json.load(sys.stdin).get("web") or {}).get("version") or "")' || true)"
  local web_version native_code
  web_version="$(python3 - "$current" "$NEW_NAME" <<'PY'
import sys
published, fallback = sys.argv[1], sys.argv[2]
def parts(value):
    bits = []
    for bit in value.split("."):
        if bit.isdigit():
            bits.append(int(bit))
        else:
            return None
    return bits
def newer(left, right):
    a, b = parts(left), parts(right)
    if not a:
        return False
    if not b:
        return True
    for index in range(max(len(a), len(b))):
        x = a[index] if index < len(a) else 0
        y = b[index] if index < len(b) else 0
        if x != y:
            return x > y
    return False
base = fallback if newer(fallback, published) else (published or fallback)
bits = [int(bit) if bit.isdigit() else 0 for bit in base.split(".")]
while len(bits) < 3:
    bits.append(0)
if not newer(fallback, published):
    bits[2] += 1
print(".".join(str(bit) for bit in bits[:3]))
PY
)"
  native_code="${MIN_NATIVE_VERSION_CODE:-$NEW_CODE}"
  log "Publishing screens ${web_version} for Android ${native_code}"
  curl --fail-with-body -sS -X POST "$API_URL/api/mobile/release/web" \
    -H "Authorization: Bearer ${MOBILE_RELEASE_TOKEN}" \
    -H "Content-Type: application/octet-stream" \
    -H "X-Release-Version: ${web_version}" \
    -H "X-Native-Version-Code: ${native_code}" \
    --data-binary @"$WEB_ZIP"
  echo
}

if [[ -n "${MOBILE_RELEASE_TOKEN:-}" ]]; then
  publish_web
elif [[ "${WEB_ONLY:-0}" == "1" ]]; then
  die "WEB_ONLY=1 needs MOBILE_RELEASE_TOKEN so the screens can be published"
else
  log "MOBILE_RELEASE_TOKEN is not set, so this build is not published to phones"
fi
rm -f "$WEB_ZIP"

if [[ "${WEB_ONLY:-0}" == "1" ]]; then
  log "Screens published. No APK was built."
  exit 0
fi

# ── 4. Capacitor sync ────────────────────────────────────────────────────────
log "cap sync android"
npx cap sync android

# ── 5. Gradle release build ──────────────────────────────────────────────────
# The kiosk app already unpacked Gradle 8.11.1 under the user Gradle home.
# Point the wrapper there so a phone build does not download it again.
LOCAL_GRADLE_HOME="${GRADLE_HOME_LOCAL:-$HOME/.gradle}"
if [[ -x "$LOCAL_GRADLE_HOME/wrapper/dists/gradle-8.11.1-all/2qik7nd48slq1ooc2496ixf4i/gradle-8.11.1/bin/gradle" ]]; then
  export GRADLE_USER_HOME="$LOCAL_GRADLE_HOME"
  log "Using Gradle 8.11.1 already installed at $GRADLE_USER_HOME"
else
  log "Local Gradle 8.11.1 not found; the wrapper will download it"
fi
[[ -f android/keystore.properties || -n "${CREDENTIS_KEYSTORE_FILE:-}" ]] ||
  die "Release signing not configured: create android/keystore.properties (storeFile, storePassword, keyAlias, keyPassword) or set CREDENTIS_KEYSTORE_FILE/CREDENTIS_KEYSTORE_PASSWORD/CREDENTIS_KEY_ALIAS/CREDENTIS_KEY_PASSWORD"
log "gradlew assembleRelease"
pushd android >/dev/null
chmod +x ./gradlew
# Same invocation as the kiosk build-and-sign-apk.sh. GRADLE_USER_HOME above
# is the home that already holds the unpacked 8.11.1 distribution.
./gradlew assembleRelease || { echo "Gradle build failed"; exit 1; }
popd >/dev/null

APK="$(ls -t android/app/build/outputs/apk/release/*.apk 2>/dev/null | head -1)"
[[ -n "$APK" ]] || die "Build finished but no APK found under android/app/build/outputs/apk/release"

OUT_DIR="dist"
mkdir -p "$OUT_DIR"
OUT_APK="$OUT_DIR/credentis-${NEW_NAME}-${NEW_CODE}.apk"
cp "$APK" "$OUT_APK"

if [[ -n "${MOBILE_RELEASE_TOKEN:-}" ]]; then
  log "Publishing install file ${NEW_NAME} (${NEW_CODE})"
  curl --fail-with-body -sS -X POST "$API_URL/api/mobile/release/apk" \
    -H "Authorization: Bearer ${MOBILE_RELEASE_TOKEN}" \
    -H "Content-Type: application/vnd.android.package-archive" \
    -H "X-Version-Code: ${NEW_CODE}" \
    -H "X-Version-Name: ${NEW_NAME}" \
    --data-binary @"$OUT_APK"
  echo
fi

log "APK ready"
echo "  API URL : $NEXT_PUBLIC_API_URL"
echo "  Version : $NEW_NAME ($NEW_CODE)"
echo "  APK     : $HERE/$OUT_APK"
