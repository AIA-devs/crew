#!/bin/bash
set -uo pipefail

if [ "${CI:-}" != true ]; then
  echo "perf-switch.sh moves the mouse, clicks into the Crew app and reinstalls it in the simulator; it runs on CI only (CI=true)" >&2
  exit 1
fi

usage="usage: perf-switch.sh mac <label> <Crew.app> <output folder> <seed.json> | sim <label> <Crew.app> <output folder> <seed.json> <simulator udid>"
mode="${1:?$usage}"
label="${2:?$usage}"
app="$(cd "${3:?$usage}" && pwd)"
mkdir -p "${4:?$usage}"
out="$(cd "$4" && pwd)"
seed="${5:?$usage}"
udid="${6:-}"
here="$(cd "$(dirname "$0")" && pwd)"
socket="${CREW_SOCKET:-ws://127.0.0.1:4831/ws}"
health="$(echo "$socket" | sed -E 's#^ws#http#; s#/ws$#/healthz#')"
server="${health%/healthz}"
bundle_id="dev.aiadevs.crew"
process="Crew"
notes="$out/notes-$mode-$label.txt"
tool="${PERF_TOOL:-$out/mac-snapshot-tool}"
gap="${PERF_GAP:-1.6}"
full_delay=90

note() { echo "$(date +%H:%M:%S) $*" | tee -a "$notes"; }
limit() { local seconds="$1"; shift; perl -e 'alarm shift; exec @ARGV' "$seconds" "$@"; }

agents=()
while IFS= read -r id; do agents+=("$id"); done < <(jq -r '.agents[]' "$seed")
cycle="$(IFS=,; echo "${agents[*]}")"
agent_name() { jq -r --arg id "$1" '.[] | select(.id == $id) | .name' "$here/snapshot-agents.json"; }

if [ ! -x "$tool" ]; then
  swiftc -O "$here/mac-snapshot-tool.swift" -o "$tool" >> "$notes" 2>&1 || note "mac-snapshot-tool did not compile"
fi
run_tool() { limit 60 "$tool" "$@" 2>&1; }

clients() { curl -s --max-time 2 "$health" | jq -r '.clients // 0' 2>/dev/null || echo 0; }

wait_line() {
  local file="$1" pattern="$2" seconds="$3"
  for _ in $(seq 1 $((seconds * 4))); do
    grep -q "$pattern" "$file" 2>/dev/null && return 0
    sleep 0.25
  done
  return 1
}

sample_pid() {
  local pid="$1" seconds="$2" file="$3"
  limit $((seconds + 90)) sample "$pid" "$seconds" 1 -mayDie -file "$file" > "$file.log" 2>&1
  if [ ! -s "$file" ]; then
    note "sample without sudo failed: $(tail -2 "$file.log" | tr '\n' ' ')"
    limit $((seconds + 90)) sudo -n sample "$pid" "$seconds" 1 -mayDie -file "$file" >> "$file.log" 2>&1 || true
    sudo -n chown "$(id -u)" "$file" 2>/dev/null || true
  fi
  [ -s "$file" ] && note "sampled $pid for ${seconds}s into $(basename "$file")" || note "no sample of $pid"
}

app_pid() { pgrep -x "$process" | head -1; }

quit_app() {
  pkill -x "$process" || true
  for _ in $(seq 1 40); do
    [ -z "$(app_pid)" ] && return 0
    sleep 0.25
  done
  pkill -9 -x "$process" || true
  sleep 0.5
}

mac_launch() {
  local tag="$1"
  shift
  : > "$out/mac-$label-$tag.out.log"
  open -n -a "$app" --stdout "$out/mac-$label-$tag.out.log" --stderr "$out/mac-$label-$tag.err.log" --args -crew.serverURL "$socket" -crewAgentPage closed "$@"
  if ! wait_line "$out/mac-$label-$tag.out.log" '"probe":"ready"' 60; then
    note "the app did not get ready ($tag), clients $(clients)"
    return 1
  fi
  note "ready ($tag), pid $(app_pid), clients $(clients)"
}

clicks() {
  local pass="$1" count="$2" limit="${3:-${#rows[@]}}" i=0 n
  while [ "$i" -lt "$count" ]; do
    for n in $(seq 0 $((limit - 1))); do
      [ "$i" -ge "$count" ] && break
      echo "$pass $(run_tool clickin "$process" ${rows[$n]})" >> "$out/mac-$label-clicks.txt"
      i=$((i + 1))
      sleep "$gap"
    done
  done
}

record() {
  limit $(($2 + 20)) screencapture -v -V "$2" -x "$out/$1.mov" > "$out/$1.rec.log" 2>&1 &
  recorder=$!
}

burst() {
  local k
  for k in $(seq -w 1 "$2"); do
    screencapture -x -t jpg "$out/$1-$k.jpg" 2>/dev/null || true
  done
}

header_spot() {
  local needles=() agent dx dy rest
  for agent in "${agents[@]}"; do needles+=("$(agent_name "$agent"): details"); done
  while read -r dx dy rest; do
    [[ "$dx" =~ ^-?[0-9]+$ && "$dy" =~ ^-?[0-9]+$ ]] || continue
    header="$dx $dy"
    note "agent name in the header: $dx,$dy $rest"
    return 0
  done < <(run_tool offsets "$(app_pid)" "$process" "${needles[@]}")
  header=""
  note "agent name in the header not found"
  return 1
}

page_toggle() {
  if [ -n "${header:-}" ]; then
    run_tool clickin "$process" $header
  else
    run_tool key i command
  fi
}

pane_toggles() {
  local tag="$1" launch="$2" way bursting n
  for n in 1 2 3; do
    for way in open close; do
      echo "$tag $way plain $(page_toggle)" >> "$out/mac-$label-pane.txt"
      sleep 1.6
    done
    hang_check "$launch" || return 1
  done
  if [ "$tag" != busy ]; then
    sample_pid "$(app_pid)" 9 "$out/mac-$label-$tag-toggles-sample.txt" &
    local sampler=$!
    sleep 1
    for n in 1 2; do
      for way in open close; do
        echo "$tag $way sampled $(page_toggle)" >> "$out/mac-$label-pane.txt"
        sleep 1.6
      done
    done
    hang_check "$launch" || { wait "$sampler"; return 1; }
    wait "$sampler"
  fi
  for way in open close; do
    record "mac-$label-$tag-$way" 3
    sleep 1
    echo "$tag $way video $(page_toggle)" >> "$out/mac-$label-pane.txt"
    wait "$recorder"
    sleep 0.5
  done
  for way in open close; do
    burst "mac-$label-$tag-$way-still" 8 &
    bursting=$!
    sleep 0.15
    echo "$tag $way stills $(page_toggle)" >> "$out/mac-$label-pane.txt"
    wait "$bursting"
    sleep 1
  done
  hang_check "$launch"
}

save_shots() {
  local tag="$1" name data
  grep '^CREWSHOT ' "$out/mac-$label-$tag.out.log" 2>/dev/null | while read -r _ name data; do
    printf '%s' "$data" | base64 -D > "$out/mac-$label-$tag-shot-$name" 2>/dev/null || true
  done
  note "in-app shots ($tag): $(ls "$out"/mac-"$label"-"$tag"-shot-* 2>/dev/null | wc -l | tr -d ' ')"
}

loop_check() {
  local tag="$1" file="$out/mac-$label-$1.err.log" before after
  before=$(wc -c < "$file" 2>/dev/null || echo 0)
  sleep 1
  after=$(wc -c < "$file" 2>/dev/null || echo 0)
  note "stderr ($tag): $after bytes, $((after - before)) in the last second"
  if [ $((after - before)) -gt 100000 ]; then
    note "the app keeps writing to stderr ($tag): $(tail -1 "$file" | cut -c1-120)"
    hang_dump "$tag"
    return 1
  fi
}

hang_check() {
  local tag="$1" file="$out/mac-$label-$1.out.log" age
  age=$(( $(date +%s) - $(stat -f %m "$file" 2>/dev/null || date +%s) ))
  [ "$age" -gt 4 ] || return 0
  note "no probe output ($tag) for ${age}s"
  hang_dump "$tag"
  return 1
}

hang_dump() {
  local tag="$1" pid stamp report
  pid="$(app_pid)"
  [ -n "$pid" ] || return 0
  stamp="$(date +%H%M%S)"
  limit 150 sample "$pid" 1 50 -mayDie -file "$out/mac-$label-$tag-hang-$stamp.txt" > "$out/mac-$label-$tag-hang-$stamp.log" 2>&1 || note "sample of the hung app failed"
  limit 90 log show --last 3m --style compact --predicate 'process == "Crew"' 2>&1 | tail -c 4000000 > "$out/mac-$label-$tag-log-$stamp.txt"
  touch "$out/.before-abort"
  kill -ABRT "$pid" 2>/dev/null || true
  for _ in $(seq 1 90); do
    report="$(find "$HOME/Library/Logs/DiagnosticReports" -name 'Crew*.ips' -newer "$out/.before-abort" 2>/dev/null | head -1)"
    [ -n "$report" ] && break
    sleep 1
  done
  if [ -n "$report" ]; then
    sleep 2
    cp "$report" "$out/mac-$label-$tag-abort-$stamp.ips"
    note "crash report of the hung app: $(basename "$report")"
  else
    note "no crash report of the hung app"
  fi
}

trim_logs() {
  local file
  for file in "$out"/mac-"$label"-*.err.log; do
    [ -f "$file" ] || continue
    note "$(basename "$file"): $(grep -c 'AttributeGraph: cycle detected' "$file") AttributeGraph cycle lines, $(wc -c < "$file") bytes"
    if [ "$(wc -c < "$file")" -gt 20000000 ]; then
      head -c 10000000 "$file" > "$file.head"
      tail -c 1000000 "$file" > "$file.tail"
      rm -f "$file"
    fi
  done
}

clicks_launch() {
  mac_launch clicks -crewPerfShots 13,14 || return 1
  note "place: $(run_tool place "$(app_pid)" 40 40 1280 860)"
  sleep 3
  clicks clean 10
  [ -n "${header:-}" ] || header_spot
  sleep 1
  pane_toggles default clicks || return 0
  save_shots clicks
  note "agent page: $(page_toggle)"
  sleep 2
  screencapture -x "$out/mac-$label-page.png" || true
  clicks page 6
  screencapture -x "$out/mac-$label-page-end.png" || true
  note "agent page: $(page_toggle)"
  sleep 2
  hang_check clicks || return 0
  loop_check clicks || return 0
  node "$here/seed-snapshot.mjs" --url "$server" --busy 44 > "$out/mac-$label-busy.log" 2>&1 &
  local busy=$!
  sleep 4
  clicks busy 6
  pane_toggles busy clicks || { wait "$busy"; return 0; }
  loop_check clicks || { wait "$busy"; return 0; }
  wait "$busy"
  sleep 1
  loop_check clicks
}

keep_launch() {
  mac_launch keep -crewKeepChats 1 -crewPerfShots 13,14 || return 1
  note "place: $(run_tool place "$(app_pid)" 40 40 1280 860)"
  sleep 3
  clicks keep 9 3
  [ -n "${header:-}" ] || header_spot
  pane_toggles keep keep || return 0
  save_shots keep
  node "$here/seed-snapshot.mjs" --url "$server" --busy 14 > "$out/mac-$label-keepbusy.log" 2>&1 &
  local keepbusy=$!
  sleep 4
  clicks keepbusy 6 3
  wait "$keepbusy"
  screencapture -x "$out/mac-$label-keep.png" || true
  loop_check keep
}

inspector_launch() {
  mac_launch inspector -crewAgentPane inspector || return 1
  note "place: $(run_tool place "$(app_pid)" 40 40 1280 860)"
  sleep 3
  clicks warm 1
  sleep 1
  [ -n "${header:-}" ] || header_spot
  pane_toggles inspector inspector || return 0
  note "inspector agent page: $(page_toggle)"
  sleep 2
  screencapture -x "$out/mac-$label-inspector.png" || true
  clicks inspector 6
  loop_check inspector
}

flood() {
  node "$here/seed-snapshot.mjs" --url "$server" --flood "$1" > "$out/$mode-$label-flood-$1.log" 2>&1 || note "the flood of $1 messages failed: $(tail -1 "$out/$mode-$label-flood-$1.log")"
  note "$(tail -1 "$out/$mode-$label-flood-$1.log")"
}

flood_once() {
  [ -e "$out/flooded" ] && return 0
  flood 210
  touch "$out/flooded"
}

full_launch() {
  mac_launch full -crewPerfCycle "$cycle" -crewPerfCount 21 -crewPerfGap 2 -crewPerfDelay "$full_delay" || return 1
  note "place: $(run_tool place "$(app_pid)" 40 40 1280 860)"
  flood 420
  grep -q '"probe":"cycle-start"' "$out/mac-$label-full.out.log" && note "the cycle started before the chats were full"
  wait_line "$out/mac-$label-full.out.log" '"probe":"cycle-start"' "$full_delay" || note "no cycle start (full)"
  wait_line "$out/mac-$label-full.out.log" '"probe":"cycle-done"' 90 || note "no cycle end (full)"
  note "memory after the full chats: $(ps -o rss= -p "$(app_pid)" | tr -d ' ') KB"
  screencapture -x "$out/mac-$label-full.png" || true
  loop_check full
}

scroll_launch() {
  local tag="$1" n
  shift
  mac_launch "$tag" "$@" || return 1
  note "place: $(run_tool place "$(app_pid)" 40 40 1280 860)"
  sleep 3
  echo "$tag open $(run_tool clickin "$process" ${rows[0]})" >> "$out/mac-$label-scroll.txt"
  sleep 4
  for n in 1 2 3 4 5; do
    scroll_burst "$tag" up "$n" 2400 || return 0
  done
  for n in 1 2; do
    scroll_burst "$tag" down "$n" -2400 || return 0
  done
  screencapture -x "$out/mac-$label-$tag.png" || true
  loop_check "$tag"
}

scroll_burst() {
  local tag="$1" way="$2" n="$3" pixels="$4" file="$out/mac-$label-$1.out.log" before
  before=$(grep -c '"probe":"scroll"' "$file" 2>/dev/null || true)
  echo "$tag $way $n $(run_tool wheel 520 470 "$pixels" 60 16)" >> "$out/mac-$label-scroll.txt"
  for _ in $(seq 1 32); do
    [ "$(grep -c '"probe":"scroll"' "$file" 2>/dev/null || true)" -gt "${before:-0}" ] && { sleep 1.5; return 0; }
    sleep 0.25
  done
  note "no scroll trial from the probe ($tag $way $n) within 8 s"
  hang_dump "$tag"
  return 1
}

mac() {
  quit_app
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app" || note "lsregister failed"
  : > "$out/mac-$label-clicks.txt"
  mac_launch scan || return 1
  sleep 2
  note "arrange: $(run_tool arrange "$(app_pid)" 40 40 1280 860)"
  sleep 2
  local needles=()
  for agent in "${agents[@]}"; do needles+=("$(agent_name "$agent"),"); done
  run_tool offsets "$(app_pid)" "$process" "${needles[@]}" > "$out/mac-$label-offsets.txt"
  cat "$out/mac-$label-offsets.txt" >> "$notes"
  quit_app
  rows=()
  while read -r dx dy rest; do
    [ "$dx" = missing ] && continue
    rows+=("$dx $dy")
  done < "$out/mac-$label-offsets.txt"
  if [ "${PERF_FULL_ONLY:-}" = 1 ]; then
    flood_once
    full_launch
    quit_app
    if [ "${#rows[@]}" -ge 1 ]; then
      scroll_launch scrolltext1
      quit_app
    fi
    trim_logs
    return 0
  fi
  if [ "${#rows[@]}" -ge 1 ] && [ "$label" = after ]; then
    for n in 1 2; do
      scroll_launch "scrolltext$n"
      quit_app
      scroll_launch "scrollplain$n" -crewPerfPlainText YES
      quit_app
    done
  fi
  if [ "${PERF_SCROLL_ONLY:-}" = 1 ]; then
    trim_logs
    return 0
  fi
  if [ "${#rows[@]}" -ge 3 ]; then
    if [ "$label" = after ]; then
      keep_launch
      quit_app
    fi
    clicks_launch
    quit_app
    if [ "$label" = after ]; then
      inspector_launch
      quit_app
    fi
  else
    note "fewer than three sidebar rows found; no clicks"
  fi
  mac_launch cycle -crewPerfCycle "$cycle" -crewPerfCount 8 -crewPerfGap "$gap" -crewPerfDelay 5 || return 1
  note "place: $(run_tool place "$(app_pid)" 40 40 1280 860)"
  wait_line "$out/mac-$label-cycle.out.log" '"probe":"cycle-start"' 20 || note "no cycle start"
  sample_pid "$(app_pid)" 14 "$out/mac-$label-sample.txt" &
  local sampler=$!
  wait_line "$out/mac-$label-cycle.out.log" '"probe":"cycle-done"' 60 || note "no cycle end"
  wait "$sampler"
  loop_check cycle
  quit_app
  trim_logs
}

sim_launch() {
  local tag="$1" count="$2" delay="${3:-5}"
  : > "$out/sim-$label-$tag.out.log"
  local launched
  launched="$(limit 60 xcrun simctl launch --terminate-running-process --stdout="$out/sim-$label-$tag.out.log" --stderr="$out/sim-$label-$tag.err.log" "$udid" "$bundle_id" \
    -crew.serverURL "$socket" -crewPerfCycle "$cycle" -crewPerfCount "$count" -crewPerfGap "$gap" -crewPerfDelay "$delay" 2>&1)"
  note "launch ($tag): $launched"
  sim_app="${launched##*: }"
  wait_line "$out/sim-$label-$tag.out.log" '"probe":"ready"' 90 || note "the simulator app did not get ready ($tag), clients $(clients)"
}

sim() {
  [ -n "$udid" ] || { note "no simulator"; return 1; }
  limit 300 xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1 || note "bootstatus failed"
  xcrun simctl terminate "$udid" "$bundle_id" > /dev/null 2>&1 || true
  xcrun simctl uninstall "$udid" "$bundle_id" > /dev/null 2>&1 || true
  limit 120 xcrun simctl install "$udid" "$app" || { note "install failed"; return 1; }
  if [ "${PERF_FULL_ONLY:-}" = 1 ]; then
    flood_once
    sim_launch full 21 "$full_delay"
    flood 420
    grep -q '"probe":"cycle-start"' "$out/sim-$label-full.out.log" && note "the cycle started before the chats were full (sim)"
    wait_line "$out/sim-$label-full.out.log" '"probe":"cycle-start"' "$full_delay" || note "no cycle start (sim, full)"
    wait_line "$out/sim-$label-full.out.log" '"probe":"cycle-done"' 90 || note "no cycle end (sim, full)"
    limit 30 xcrun simctl io "$udid" screenshot "$out/sim-$label-full.png" > /dev/null 2>&1 || true
    xcrun simctl terminate "$udid" "$bundle_id" > /dev/null 2>&1 || true
    return 0
  fi
  sim_launch clean 10
  wait_line "$out/sim-$label-clean.out.log" '"probe":"cycle-done"' 60 || note "no cycle end (clean)"
  sim_launch sampled 6
  wait_line "$out/sim-$label-sampled.out.log" '"probe":"cycle-start"' 20 || note "no cycle start (sampled)"
  if [ -n "${sim_app:-}" ] && [ "$sim_app" -eq "$sim_app" ] 2>/dev/null; then
    sample_pid "$sim_app" 11 "$out/sim-$label-sample.txt" &
    local sampler=$!
  fi
  wait_line "$out/sim-$label-sampled.out.log" '"probe":"cycle-done"' 60 || note "no cycle end (sampled)"
  [ -n "${sampler:-}" ] && wait "$sampler"
  xcrun simctl terminate "$udid" "$bundle_id" > /dev/null 2>&1 || true
}

note "$mode $label: $app"
case "$mode" in
  mac) mac ;;
  sim) sim ;;
  *) echo "$usage" >&2; exit 1 ;;
esac
note "done $mode $label"
