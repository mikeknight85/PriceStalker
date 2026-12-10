#!/bin/sh
set -eu

mode="$(printf '%s' "${BROWSER_HEADLESS:-false}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"

if [ "${mode}" != "true" ] && [ -z "${DISPLAY:-}" ]; then
  DISPLAY_NUM="${XVFB_DISPLAY_NUM:-99}"
  XVFB_SCREEN="${XVFB_SCREEN:-1920x1080x24}"
  export DISPLAY=":${DISPLAY_NUM}"

  # Clear stale lock/socket if a previous container stopped ungracefully.
  rm -f "/tmp/.X${DISPLAY_NUM}-lock" "/tmp/.X11-unix/X${DISPLAY_NUM}"

  Xvfb "${DISPLAY}" -screen 0 "${XVFB_SCREEN}" -nolisten tcp -ac -noreset &
  XVFB_PID=$!

  i=0
  while [ ! -S "/tmp/.X11-unix/X${DISPLAY_NUM}" ] && [ "${i}" -lt 50 ]; do
    if ! kill -0 "${XVFB_PID}" 2>/dev/null; then
      echo "scraper-entrypoint: Xvfb exited unexpectedly before creating ${DISPLAY}" >&2
      exit 1
    fi
    sleep 0.1
    i=$((i + 1))
  done

  if [ ! -S "/tmp/.X11-unix/X${DISPLAY_NUM}" ]; then
    echo "scraper-entrypoint: timed out waiting for Xvfb socket on ${DISPLAY}" >&2
    kill "${XVFB_PID}" 2>/dev/null || true
    exit 1
  fi
fi

exec "$@"
