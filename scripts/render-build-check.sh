#!/usr/bin/env bash
# Build one commit the way Render builds it, before you push it.
#
#   scripts/render-build-check.sh            # HEAD
#   scripts/render-build-check.sh <commit>   # any commit, e.g. origin/sgk-jobs
#   scripts/render-build-check.sh --install  # fresh yarn install / npm ci instead of reusing node_modules
#
# Only committed files are built (git archive), so a change still sitting in the working tree
# cannot make the build pass here and fail on Render. The portal gets only what
# deploy/render/Dockerfile.portal copies into its build stage, so a shared screen that imports a
# server file the image does not copy fails here too.
set -euo pipefail

ROOT="$(cd -- "$(dirname "$0")/.." && pwd)"
INSTALL=0
COMMIT=HEAD
for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=1 ;;
    *) COMMIT="$arg" ;;
  esac
done

cd "$ROOT"
SHA="$(git rev-parse --verify "$COMMIT^{commit}")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/render-build-${SHA:0:7}-XXXX")"
trap 'rm -rf "$WORK"' EXIT

image_node="$(git show "$SHA:deploy/render/Dockerfile.api" | sed -n 's/^FROM node:\([0-9.]*\).*/\1/p' | head -1)"
if [ "$(node -v 2>/dev/null)" != "v${image_node}" ]; then
  echo "warning: node is $(node -v 2>/dev/null || echo missing); Render builds with ${image_node}" >&2
fi

link_or_install() { # <build dir> <same dir in the repo, or .> <lockfile> <install command...>
  local dir="$1" rel="$2" lock="$3"; shift 3
  if [ "$INSTALL" = 1 ] || [ ! -d "$ROOT/$rel/node_modules" ]; then
    (cd "$dir" && "$@")
    return
  fi
  if ! git diff --quiet "$SHA" -- "$rel/package.json" "$rel/$lock"; then
    echo "warning: $rel/package.json or $lock differs from $SHA here; reusing local node_modules anyway (use --install to be exact)" >&2
  fi
  ln -s "$ROOT/$rel/node_modules" "$dir/node_modules"
}

echo "== API: yarn build at ${SHA:0:7}"
mkdir -p "$WORK/api"
git archive "$SHA" | tar -x -C "$WORK/api"
# .dockerignore patterns match from the repo root only, so nested test files do reach the image.
rm -rf "$WORK/api/tests" "$WORK/api/docs" "$WORK"/api/*.md
link_or_install "$WORK/api" . yarn.lock yarn install --frozen-lockfile --network-timeout 600000
(cd "$WORK/api" && yarn build >"$WORK/api.log" 2>&1) || { tail -40 "$WORK/api.log"; echo "API build FAILED at ${SHA:0:7}" >&2; exit 1; }
test -f "$WORK/api/build/index.js" || { echo "API build left no build/index.js" >&2; exit 1; }
echo "API build ok"

echo "== Portal: next build at ${SHA:0:7}, with only what Dockerfile.portal copies"
mkdir -p "$WORK/portal"
# Build-stage COPY lines into /repo (src files, credo-ui/shared), then the portal itself.
mapfile -t PORTAL_PATHS < <(git show "$SHA:deploy/render/Dockerfile.portal" | sed -n 's#^COPY \([^- ][^ ]*\) /repo/.*#\1#p')
PORTAL_PATHS+=(credo-ui/portal)
git archive "$SHA" -- "${PORTAL_PATHS[@]}" | tar -x -C "$WORK/portal"
link_or_install "$WORK/portal/credo-ui/portal" credo-ui/portal package-lock.json npm ci --legacy-peer-deps
api="https://ldk-ifacilities-api.onrender.com"
(cd "$WORK/portal/credo-ui/portal" && NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 \
  NEXT_PUBLIC_VC_REPO="$api" NEXT_PUBLIC_BACKEND_URL="$api" \
  NEXT_PUBLIC_ISSUER_API_BASE="$api/oidc/issuer" NEXT_PUBLIC_VERIFIER_API_BASE="$api/oidc/verifier" \
  NEXT_PUBLIC_CREDO_API_KEY=test-api-key-12345 npm run build >"$WORK/portal.log" 2>&1) ||
  { grep -E 'error|Error' "$WORK/portal.log" | tail -30; echo "Portal build FAILED at ${SHA:0:7}" >&2; exit 1; }
echo "Portal build ok"
echo "Both Render builds pass at ${SHA:0:7}"
