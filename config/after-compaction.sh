#!/bin/sh
token="${CREW_HOME:-$HOME/crew}/cli-token"
[ -n "$T3CODE_THREAD_ID" ] && [ -r "$token" ] || exit 0
answer=$(curl -sf --noproxy '*' --connect-timeout 1 --max-time 5 -K /dev/fd/3 -H "X-Crew-Thread: $T3CODE_THREAD_ID" -H "Content-Type: application/json" --data-binary @- "http://127.0.0.1:${CREW_PORT:-4830}/hooks/compacted?part=$1" 2>/dev/null 3<<EOF
header = "Authorization: Bearer $(cat "$token")"
EOF
) || exit 0
printf '%s' "$answer"
exit 0
