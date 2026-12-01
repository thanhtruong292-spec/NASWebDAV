#!/bin/sh
# A protected ping returning 401 still proves that the API is serving requests.
set -eu
exec 9>/run/nas-api-watchdog.lock
flock -n 9 || exit 0
failures=/run/nas-api-watchdog.failures
if ! systemctl is-active --quiet nas_api.service; then
    rm -f "$failures"
    exit 0
fi

for scheme in http https; do
    status=$(curl -q -ksS --noproxy '*' --head --max-time 4 -o /dev/null \
        -w '%{http_code}' "$scheme://127.0.0.1:5050/api/ping" 2>/dev/null) || continue
    case "$status" in
        200|204|401) rm -f "$failures"; exit 0 ;;
    esac
done

count=0
if [ -r "$failures" ]; then
    read -r count < "$failures" || count=0
fi
case "$count" in ''|*[!0-9]*) count=0 ;; esac
count=$((count + 1))
if [ "$count" -lt 3 ]; then
    printf '%s\n' "$count" > "$failures"
else
    rm -f "$failures"
    systemctl try-restart nas_api.service
fi
