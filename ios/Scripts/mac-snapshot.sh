#!/bin/bash
set -uo pipefail

usage="usage: mac-snapshot.sh <Crew.app> <output folder> [seed.json]"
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
tools="$(mktemp -d)"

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

cat > "$tools/windowid.swift" <<'SWIFT'
import CoreGraphics
import Foundation

let owner = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "Crew"
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
var best: (number: Int, area: Double, bounds: [String: Double]) = (0, 0, [:])
for info in windows {
    guard info[kCGWindowOwnerName as String] as? String == owner, info[kCGWindowLayer as String] as? Int == 0 else { continue }
    let bounds = info[kCGWindowBounds as String] as? [String: Double] ?? [:]
    let area = (bounds["Width"] ?? 0) * (bounds["Height"] ?? 0)
    if area > best.area, let number = info[kCGWindowNumber as String] as? Int {
        best = (number, area, bounds)
    }
}
guard best.number > 0 else { exit(1) }
print("\(best.number) \(Int(best.bounds["X"] ?? 0)),\(Int(best.bounds["Y"] ?? 0)) \(Int(best.bounds["Width"] ?? 0))x\(Int(best.bounds["Height"] ?? 0))")
SWIFT
swiftc -O "$tools/windowid.swift" -o "$tools/windowid" >> "$notes" 2>&1 || note "windowid helper did not compile: whole-screen shots only"

clients() { curl -s --max-time 2 "$health" | jq -r '.clients // 0' 2>/dev/null || echo 0; }

wait_connected() {
  for _ in $(seq 1 60); do
    if [ "$(clients)" -ge 1 ] 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  return 1
}

running() { pgrep -x "$process" > /dev/null; }

quit_app() {
  pkill -x "$process" || true
  for _ in $(seq 1 40); do
    running || return 0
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
    running && return 0
    sleep 0.25
  done
  note "the app did not start ($tag)"
  return 1
}

window() { [ -x "$tools/windowid" ] && "$tools/windowid" "$process" 2>/dev/null | head -1; }

shot() {
  local name="$1"
  screencapture -x "$out/$name-screen.png" || note "screencapture failed for $name"
  local info id
  info="$(window)"
  id="${info%% *}"
  if [ -n "$id" ]; then
    screencapture -x -o -l"$id" "$out/$name.png" || note "window capture failed for $name"
  fi
  note "shot $name (window ${info:-not found})"
}

ax() {
  limit 60 osascript - "$@" 2>&1
}

arrange() {
  ax "$bundle_id" "$width" "$height" <<'APPLESCRIPT'
on run argv
  tell application "System Events"
    tell (first process whose bundle identifier is (item 1 of argv))
      set frontmost to true
      tell window 1
        set position to {60, 60}
        set size to {(item 2 of argv) as integer, (item 3 of argv) as integer}
        return (position as text) & " " & (size as text)
      end tell
    end tell
  end tell
end run
APPLESCRIPT
}

press() {
  ax "$bundle_id" "$1" <<'APPLESCRIPT'
on run argv
  set theNeedle to item 2 of argv
  tell application "System Events"
    tell (first process whose bundle identifier is (item 1 of argv))
      set frontmost to true
      repeat with theItem in (entire contents of window 1)
        set theLabel to ""
        try
          set theLabel to (description of theItem) as text
        end try
        set theTitle to ""
        try
          set theTitle to (name of theItem) as text
        end try
        if theLabel starts with theNeedle or theTitle starts with theNeedle then
          set theRole to (role of theItem) as text
          try
            perform action "AXPress" of theItem
            return "pressed " & theRole & ": " & theLabel
          on error
            click theItem
            return "clicked " & theRole & ": " & theLabel
          end try
        end if
      end repeat
    end tell
  end tell
  return "not found: " & theNeedle
end run
APPLESCRIPT
}

tree() {
  ax "$bundle_id" <<'APPLESCRIPT'
on run argv
  set theLines to {}
  tell application "System Events"
    tell (first process whose bundle identifier is (item 1 of argv))
      repeat with theItem in (entire contents of window 1)
        set theRole to ""
        set theLabel to ""
        set theTitle to ""
        set theValue to ""
        try
          set theRole to (role of theItem) as text
        end try
        try
          set theLabel to (description of theItem) as text
        end try
        try
          set theTitle to (name of theItem) as text
        end try
        try
          set theValue to (value of theItem) as text
        end try
        set end of theLines to theRole & " | " & theTitle & " | " & theLabel & " | " & theValue
      end repeat
    end tell
  end tell
  set AppleScript's text item delimiters to linefeed
  return theLines as text
end run
APPLESCRIPT
}

alerts() {
  ax <<'APPLESCRIPT'
on run argv
  set theLines to {}
  tell application "System Events"
    repeat with theName in {"UserNotificationCenter", "NotificationCenter", "CoreServicesUIAgent", "SecurityAgent"}
      set theProcess to theName as text
      if exists process theProcess then
        tell process theProcess
          repeat with theWindow in windows
            set theText to ""
            try
              repeat with theItem in (entire contents of theWindow)
                try
                  set theText to theText & ((role of theItem) as text) & "=" & ((description of theItem) as text) & "/" & ((name of theItem) as text) & "; "
                end try
              end repeat
            end try
            set end of theLines to theProcess & ": " & theText
          end repeat
        end tell
      end if
    end repeat
  end tell
  set AppleScript's text item delimiters to linefeed
  return theLines as text
end run
APPLESCRIPT
}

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
  sleep 4
  note "arrange: $(arrange)"
  sleep 2
  note "alerts: $(alerts | tr '\n' ';')"
  shot "01-list-$theme"
  if [ "$theme" = light ]; then
    tree > "$out/ui-tree-list.txt"
  fi
  note "waiting for you: $(press "Waiting for you")"
  sleep 3
  shot "02-waiting-for-you-$theme"
  local n=3
  for agent in ${agents[@]+"${agents[@]}"}; do
    open_chat "$agent" chat 3
    shot "0$n-chat-$agent-$theme"
    if [ "$theme" = light ] && [ "$agent" = "$question_agent" ]; then
      tree > "$out/ui-tree-chat-$agent.txt"
    fi
    n=$((n + 1))
    [ "$n" -gt 5 ] && break
  done
  if [ -n "$question_agent" ] && [ -n "$question_id" ]; then
    open_chat "$question_agent" "$question_id" 4
    shot "0$n-answer-sheet-$question_agent-$theme"
  fi
  note "alerts: $(alerts | tr '\n' ';')"
  quit_app
}

note "app: $app"
note "socket: $socket"
{
  codesign -dvv "$app" 2>&1
  codesign -d --entitlements - "$app" 2>&1
} > "$out/codesign.txt"
note "display: $(system_profiler SPDisplaysDataType 2>/dev/null | grep -E 'Resolution' | head -1 | xargs)"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$app" || note "lsregister failed"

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
