#!/usr/bin/env bash
set -euo pipefail

REPO="${HIP_AGY_CODEX_REPO:-hipshows/hip-agy-codex}"
VERSION="${VERSION:-latest}"
TARGET_DIR="${HIP_AGY_CODEX_DIR:-${HOME}/.gemini/config/plugins/hip-agy-codex}"

for cmd in curl unzip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: '$cmd' is required to install hip-agy-codex." >&2
    exit 1
  fi
done

if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  TAG="v${VERSION#v}"
  BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
fi

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "Downloading hip-agy-codex (${VERSION}) from ${REPO}..."
curl -fsSL "${BASE_URL}/hip-agy-codex.zip" -o "${TMP_DIR}/hip-agy-codex.zip"
curl -fsSL "${BASE_URL}/SHA256SUMS.txt" -o "${TMP_DIR}/SHA256SUMS.txt"

EXPECTED_SHA="$(awk '/hip-agy-codex\.zip$/ {print $1}' "${TMP_DIR}/SHA256SUMS.txt" | head -n 1)"
if ! echo "$EXPECTED_SHA" | grep -Eq '^[a-fA-F0-9]{64}$'; then
  echo "Error: SHA256SUMS.txt does not contain a valid SHA-256 entry for hip-agy-codex.zip." >&2
  exit 1
fi

if command -v shasum >/dev/null 2>&1; then
  ACTUAL_SHA="$(shasum -a 256 "${TMP_DIR}/hip-agy-codex.zip" | awk '{print $1}')"
elif command -v sha256sum >/dev/null 2>&1; then
  ACTUAL_SHA="$(sha256sum "${TMP_DIR}/hip-agy-codex.zip" | awk '{print $1}')"
else
  echo "Error: Neither 'shasum' nor 'sha256sum' is available to verify download integrity." >&2
  exit 1
fi

if [ "$(printf '%s' "$ACTUAL_SHA" | tr '[:upper:]' '[:lower:]')" != "$(printf '%s' "$EXPECTED_SHA" | tr '[:upper:]' '[:lower:]')" ]; then
  echo "Error: SHA-256 checksum mismatch!" >&2
  exit 1
fi

mkdir -p "$TARGET_DIR"
unzip -oq "${TMP_DIR}/hip-agy-codex.zip" -d "$TARGET_DIR"

echo "Installed hip-agy-codex to: ${TARGET_DIR}"

if ! command -v node >/dev/null 2>&1; then
  echo "Warning: Node.js 22.13+ (or 24+) not found in PATH."
else
  NODE_VER="$(node -v 2>/dev/null || true)"
  NODE_MAJOR="$(printf '%s' "$NODE_VER" | sed -E 's/^v([0-9]+)\.([0-9]+).*/\1/')"
  NODE_MINOR="$(printf '%s' "$NODE_VER" | sed -E 's/^v([0-9]+)\.([0-9]+).*/\2/')"
  if echo "$NODE_MAJOR" | grep -Eq '^[0-9]+$' && echo "$NODE_MINOR" | grep -Eq '^[0-9]+$'; then
    if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 13 ]; }; then
      echo "Warning: Detected Node.js ${NODE_VER}; Node.js 22.13+ (or 24+) is required."
    fi
  fi
fi
if ! command -v codex >/dev/null 2>&1; then
  echo "Warning: Codex CLI not found. Install via: npm install -g @openai/codex && codex login"
fi

echo "Done! Open Antigravity and click hip-agy-codex in the sidebar (or reload MCP if already open)."
