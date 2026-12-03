#!/bin/bash
set -uo pipefail

usage="usage: mac-snapshot.sh <Crew.app> <output folder> [seed.json]"
here="$(cd "$(dirname "$0")" && pwd)"
app="$(cd "${1:?$usage}" && pwd)"
mkdir -p "${2:?$usage}"
out="$(cd "$2" && pwd)"
seed="${3:-}"
socket="${CREW_SOCKET:-ws://127.0.0.1:4831/ws}"
health="$(echo "$socket" | sed -E 's#^ws#http#; s#/ws$#/healthz#')"
bundle_id="dev.aiadevs.crew"
process="Crew"
width="${SNAPSHOT_WIDTH:-1280}"
height="${SNAPSHOT_HEIGHT:-860}"
notes="$out/notes.txt"
tool="$(mktemp -d)/mac-snapshot-tool"

note() { echo "$(date +%H:%M:%S) $*" | tee -a "$notes"; }
limit() { local seconds="$1"; shift; perl -e 'alarm shift; exec @ARGV' "$seconds" "$@"; }

question_agent=""
question_id=""
agents=()
if [ -n "$seed" ] && [ -f "$seed" ]; then
  question_agent="$(jq -r '.question.agentId // empty' "$seed")"
  question_id="$(jq -r '.question.questionId // empty' "$seed")"
  while IFS= read -r id; do agents+=("$id"); done < <(jq -r '.agents[]' "$seed")
fi

swiftc -O "$here/mac-snapshot-tool.swift" -o "$tool" >> "$notes" 2>&1 || note "mac-snapshot-tool did not compile: whole-screen shots only, no window arrangement or clicks"

run_tool() {
  [ -x "$tool" ] || return 1
  limit 60 "$tool" "$@" 2>&1
}

clients() { curl -s --max-time 2 "$health" | jq -r '.clients // 0' 2>/dev/null || echo 0; }

wait_connected() {
  for _ in $(seq 1 60); do
    if [ "$(clients)" -ge 1 ] 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  return 1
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

launch() {
  local tag="$1"
  shift
  open -n -a "$app" --stdout "$out/app-$tag.out.log" --stderr "$out/app-$tag.err.log" "$@"
  for _ in $(seq 1 40); do
    [ -n "$(app_pid)" ] && return 0
    sleep 0.25
  done
  note "the app did not start ($tag)"
  return 1
}

shot() {
  local name="$1"
  screencapture -x "$out/$name-screen.png" || note "screencapture failed for $name"
  local info id
  info="$(run_tool window "$process" | head -1)"
  id="${info%% *}"
  if [ -n "$id" ] && [ "$id" -eq "$id" ] 2>/dev/null; then
    screencapture -x -o -l"$id" "$out/$name.png" || note "window capture failed for $name"
  fi
  note "shot $name (window ${info:-not found})"
}

others() { run_tool windows | grep -vE "^($process|Dock|Window Server|Control Center|SystemUIServer|Spotlight|TextInputMenuAgent|Wallpaper|Menubar) " | tr '\n' ';'; }

open_chat() {
  open "crew://question?agent=$1&id=$2"
  sleep "${3:-3}"
}

session() {
  local theme="$1"
  defaults write "$prefs" crew.theme -string "$theme"
  launch "$theme" || return 1
  if ! wait_connected; then
    note "no client after launch with the saved address ($theme); relaunching with -crew.serverURL"
    quit_app
    launch "$theme-args" --args -crew.serverURL "$socket" || return 1
    wait_connected || note "still no client connected ($theme)"
  fi
  note "connected clients: $(clients)"
  sleep 3
  note "arrange: $(run_tool arrange "$(app_pid)" 40 40 "$width" "$height")"
  sleep 2
  note "other windows: $(others)"
  shot "01-list-$theme"
  if [ "$theme" = light ]; then
    run_tool tree "$(app_pid)" > "$out/ui-tree-list.txt"
  fi
  local pressed
  pressed="$(run_tool press "$(app_pid)" "Waiting for you")"
  note "waiting for you: $pressed"
  if [[ "$pressed" == pressed* || "$pressed" == clicked* ]]; then
    sleep 3
    shot "02-waiting-for-you-$theme"
    if [ "$theme" = light ]; then
      run_tool tree "$(app_pid)" > "$out/ui-tree-waiting-for-you.txt"
    fi
  fi
  local n=3
  for agent in ${agents[@]+"${agents[@]}"}; do
    open_chat "$agent" chat 3
    shot "0$n-chat-$agent-$theme"
    if [ "$theme" = light ] && [ "$agent" = "$question_agent" ]; then
      run_tool tree "$(app_pid)" > "$out/ui-tree-chat-$agent.txt"
    fi
    n=$((n + 1))
    [ "$n" -gt 5 ] && break
  done
  if [ -n "$question_agent" ] && [ -n "$question_id" ]; then
    open_chat "$question_agent" "$question_id" 4
    shot "0$n-answer-sheet-$question_agent-$theme"
  fi
  note "other windows: $(others)"
  quit_app
}

note "app: $app"
note "socket: $socket"
{
  codesign -dvv "$app" 2>&1
  codesign -d --entitlements - "$app" 2>&1
} > "$out/codesign.txt"
note "accessibility: $(run_tool trusted)"
note "display: $(run_tool display 1920 1200 | tr '\n' ';')"
defaults write com.apple.dock autohide -bool true && killall Dock 2>/dev/null || true
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app" || note "lsregister failed"
sleep 2

quit_app
launch first-launch || exit 1
sleep 6
shot "00-first-launch-no-server"
quit_app

if [ -d "$HOME/Library/Containers/$bundle_id" ]; then
  prefs="$HOME/Library/Containers/$bundle_id/Data/Library/Preferences/$bundle_id"
  note "sandboxed: defaults in the container"
else
  prefs="$HOME/Library/Preferences/$bundle_id"
  note "not sandboxed: defaults in ~/Library/Preferences"
fi
defaults write "$prefs" crew.serverURL -string "$socket"
note "defaults: $(defaults read "$prefs" 2>&1 | tr '\n' ' ')"

session light
session dark

limit 180 log show --style compact --last 15m --predicate "process == \"$process\"" > "$out/app-unified.log" 2>&1 || true
ls -1 "$out" | tee -a "$notes"
