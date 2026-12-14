#!/usr/bin/env bash
set -euo pipefail

# Generic clean-container, no-network release gate smoke test.
# Builds the repo's Containerfile or Dockerfile, starts it with --network none,
# and polls a health command passed as an argument until it succeeds or times out.

usage() {
  cat <<'EOF'
Usage:
  container-smoke.sh [options] -- <health-command>
  container-smoke.sh [options] "<health-command>"

Options:
  -f, --file <path>       Path to Containerfile or Dockerfile (default: auto-detect)
  -c, --context <dir>     Build context directory (default: .)
  -t, --timeout <sec>     Health check timeout in seconds (default: 30)
  -i, --interval <sec>    Poll interval in seconds (default: 1)
  -p, --publish <spec>    Optional port publish spec (only if needed)
      --host-health       Run health command on host instead of container exec
      --no-cache          Pass --no-cache to container build
  -h, --help              Show this help

Environment:
  CONTAINER_CLI           Override runtime binary (podman or docker)
EOF
}

FILE=""
CONTEXT="."
TIMEOUT=30
INTERVAL=1
PUBLISH=""
HOST_HEALTH=0
NO_CACHE=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--file)
      FILE="${2:-}"; shift 2 ;;
    -c|--context)
      CONTEXT="${2:-}"; shift 2 ;;
    -t|--timeout)
      TIMEOUT="${2:-}"; shift 2 ;;
    -i|--interval)
      INTERVAL="${2:-}"; shift 2 ;;
    -p|--publish)
      PUBLISH="${2:-}"; shift 2 ;;
    --host-health)
      HOST_HEALTH=1; shift ;;
    --no-cache)
      NO_CACHE=1; shift ;;
    -h|--help)
      usage; exit 0 ;;
    --)
      shift; break ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2 ;;
    *)
      break ;;
  esac
done

if [[ $# -eq 0 ]]; then
  echo "Error: health command argument is required." >&2
  usage >&2
  exit 2
fi

HEALTH_CMD="$*"

if [[ -n "${CONTAINER_CLI:-}" ]]; then
  RUNTIME="$CONTAINER_CLI"
elif command -v podman >/dev/null 2>&1; then
  RUNTIME="podman"
elif command -v docker >/dev/null 2>&1; then
  RUNTIME="docker"
else
  echo "Error: neither podman nor docker found in PATH (or set CONTAINER_CLI)." >&2
  exit 127
fi

if [[ -z "$FILE" ]]; then
  if [[ -f "$CONTEXT/Containerfile" ]]; then
    FILE="$CONTEXT/Containerfile"
  elif [[ -f "$CONTEXT/Dockerfile" ]]; then
    FILE="$CONTEXT/Dockerfile"
  else
    echo "Error: no Containerfile or Dockerfile found in '$CONTEXT'." >&2
    exit 1
  fi
fi

if [[ ! -f "$FILE" ]]; then
  echo "Error: container definition not found: $FILE" >&2
  exit 1
fi

TAG="dark-factory-smoke:$$"
CONTAINER_NAME="dark-factory-smoke-$$"
CONTAINER_ID=""

cleanup() {
  local rc=$?
  if [[ -n "$CONTAINER_ID" ]]; then
    "$RUNTIME" rm -f "$CONTAINER_ID" >/dev/null 2>&1 || true
  fi
  "$RUNTIME" rmi -f "$TAG" >/dev/null 2>&1 || true
  exit "$rc"
}
trap cleanup EXIT

BUILD_ARGS=(build -f "$FILE" -t "$TAG")
if [[ "$NO_CACHE" -eq 1 ]]; then
  BUILD_ARGS+=(--no-cache)
fi
BUILD_ARGS+=("$CONTEXT")

echo "[release-gate] Runtime: $RUNTIME"
echo "[release-gate] Building $FILE from context '$CONTEXT'..."
"$RUNTIME" "${BUILD_ARGS[@]}"

RUN_ARGS=(run -d --name "$CONTAINER_NAME" --network none)
if [[ -n "$PUBLISH" ]]; then
  RUN_ARGS+=(-p "$PUBLISH")
fi
RUN_ARGS+=("$TAG")

echo "[release-gate] Starting container with --network none..."
CONTAINER_ID="$("$RUNTIME" "${RUN_ARGS[@]}")"

echo "[release-gate] Waiting up to ${TIMEOUT}s for health command: $HEALTH_CMD"
DEADLINE=$((SECONDS + TIMEOUT))
while true; do
  RUNNING="$("$RUNTIME" inspect -f '{{.State.Running}}' "$CONTAINER_ID" 2>/dev/null || echo "false")"
  if [[ "$RUNNING" != "true" ]]; then
    echo "[release-gate] FAIL: container exited before becoming healthy." >&2
    "$RUNTIME" logs "$CONTAINER_ID" >&2 || true
    exit 1
  fi

  if [[ "$HOST_HEALTH" -eq 1 ]]; then
    if sh -c "$HEALTH_CMD" >/dev/null 2>&1; then
      echo "[release-gate] PASS: health command succeeded (host)."
      exit 0
    fi
  else
    if "$RUNTIME" exec "$CONTAINER_ID" sh -c "$HEALTH_CMD" >/dev/null 2>&1; then
      echo "[release-gate] PASS: health command succeeded inside container (--network none)."
      exit 0
    fi
  fi

  if [[ $SECONDS -ge $DEADLINE ]]; then
    echo "[release-gate] FAIL: health check timed out after ${TIMEOUT}s." >&2
    "$RUNTIME" logs "$CONTAINER_ID" >&2 || true
    exit 1
  fi

  sleep "$INTERVAL"
done
