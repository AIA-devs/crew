#!/bin/bash
set -uo pipefail

if [ "${CI:-}" != true ]; then
  echo "mac-snapshot.sh overwrites the Crew app's saved server address and changes the display mode, the Dock and the macOS appearance; it runs on CI only (CI=true)" >&2
  exit 1
fi

usage="usage: mac-snapshot.sh <Crew.app> <output folder> [seed.json]"
here="$(cd "$(dirname "$0")" && pwd)"
app="$(cd "${1:?$usage}" && pwd)"
mkdir -p "${2:?$usage}"
out="$(cd "$2" && pwd)"
seed="${3:-}"
socket="${CREW_SOCKET:-ws://127.0.0.1:4831/ws}"
health="$(echo "$socket" | sed -E 's#^ws#http#; s#/ws$#/healthz#')"
server="${health%/healthz}"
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
created_agent=""
created_name=""
archived_name=""
folder_agent=""
folder_link=""
agents=()
if [ -n "$seed" ] && [ -f "$seed" ]; then
  question_agent="$(jq -r '.question.agentId // empty' "$seed")"
  question_id="$(jq -r '.question.questionId // empty' "$seed")"
  created_agent="$(jq -r '.newAgents.created.id // empty' "$seed")"
  created_name="$(jq -r '.newAgents.created.name // empty' "$seed")"
  archived_name="$(jq -r '.newAgents.archived.name // empty' "$seed")"
  folder_agent="$(jq -r '.folder.agentId // empty' "$seed")"
  folder_link="$(jq -r '.folder.folder // empty' "$seed")"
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

look() {
  local mode="$1" dark=false result
  [ "$mode" = dark ] && dark=true
  if result="$(limit 30 osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $dark" 2>&1)"; then
    defaults write "$prefs" crew.theme -string system
    note "appearance: macOS $mode, app theme Auto"
  else
    defaults write "$prefs" crew.theme -string "$mode"
    note "appearance: macOS unchanged ($result), app theme $mode"
  fi
}

start() {
  local tag="$1" w="${2:-$width}" h="${3:-$height}"
  launch "$tag" || return 1
  if ! wait_connected; then
    note "no client after launch with the saved address ($tag); relaunching with -crew.serverURL"
    quit_app
    launch "$tag-args" --args -crew.serverURL "$socket" || return 1
    wait_connected || note "still no client connected ($tag)"
  fi
  note "connected clients: $(clients)"
  sleep 3
  note "arrange: $(run_tool arrange "$(app_pid)" 40 40 "$w" "$h")"
  sleep 2
}

overview() {
  local mode="$1"
  look "$mode"
  start "$mode" || return 1
  note "other windows: $(others)"
  shot "01-list-$mode"
  [ "$mode" = light ] && run_tool tree "$(app_pid)" > "$out/ui-tree-list.txt"
  local pressed
  pressed="$(run_tool press "$(app_pid)" "Waiting for you")"
  note "waiting for you: $pressed"
  if [[ "$pressed" == pressed* || "$pressed" == clicked* ]]; then
    sleep 3
    shot "02-waiting-for-you-$mode"
    [ "$mode" = light ] && run_tool tree "$(app_pid)" > "$out/ui-tree-waiting-for-you.txt"
  fi
  quit_app
}

chats() {
  local mode="$1"
  look "$mode"
  start "$mode-chats" || return 1
  local n=3
  for agent in ${agents[@]+"${agents[@]}"}; do
    open_chat "$agent" chat 3
    shot "0$n-chat-$agent-$mode"
    [ "$mode" = light ] && [ "$agent" = "$question_agent" ] && run_tool tree "$(app_pid)" > "$out/ui-tree-chat-$agent.txt"
    n=$((n + 1))
    [ "$n" -gt 5 ] && break
  done
  if [ -n "$question_agent" ] && [ -n "$question_id" ]; then
    open_chat "$question_agent" "$question_id" 4
    shot "0$n-answer-sheet-$question_agent-$mode"
  fi
  note "other windows: $(others)"
  quit_app
}

press() {
  local pressed
  pressed="$(run_tool press "$(app_pid)" "$@")"
  note "press $*: $pressed"
  [[ "$pressed" == pressed* || "$pressed" == clicked* ]]
}

agent_name() { jq -r --arg id "$1" '.[] | select(.id == $id) | .name' "$here/snapshot-agents.json"; }

ring() {
  curl -s --max-time 5 -X POST "$server/api/dev/ring" -H 'content-type: application/json' \
    -d "$(jq -cn --arg agentId "$1" --arg reason "$2" '{agentId: $agentId, reason: $reason}')"
}

call() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-${agents[0]:-}}" other="${agents[0]:-}" ringer="${agents[2]:-}" name
  [ -n "$agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  shot "$tag-chat-$agent-$mode"
  if press "Call $name"; then
    sleep 4
    shot "$tag-call-screen-$mode"
    if press "Minimise call"; then
      sleep 2
      shot "$tag-call-strip-$mode"
    fi
  fi
  if press "Show the agent page"; then
    sleep 2
    shot "$tag-agent-page-$mode"
    [ "$mode" = dark ] && run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-agent-page.txt"
    if [ "$tag" = 08-default ] && press "Edits the name and character"; then
      sleep 2
      shot "$tag-agent-edit-$mode"
      press "Cancel" || true
      sleep 1
    fi
    if press "Open the call screen"; then
      sleep 3
      shot "$tag-call-beside-page-$mode"
      [ "$mode" = dark ] && run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-call-beside-page.txt"
      if [ "$tag" = 07-wide ] && [ -n "$other" ] && [ "$other" != "$agent" ] && press "$(agent_name "$other"),"; then
        sleep 2
        shot "$tag-call-other-chat-$mode"
        if press "Open the call screen"; then
          sleep 3
          shot "$tag-call-back-$mode"
        fi
      fi
    fi
  fi
  press "End call" || true
  sleep 2
  if [ -n "$ringer" ] && [ "$ringer" != "$agent" ]; then
    note "ring from $ringer: $(ring "$ringer" "Нужно решить по релизу 2.4.2 до вечера")"
    sleep 4
    shot "$tag-incoming-$mode"
    press "Decline call" || true
    sleep 2
  fi
  note "other windows: $(others)"
  quit_app
}

keys() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[4]:-${agents[0]:-}}"
  [ -n "$agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  shot "$tag-photos-$mode"
  note "composer: $(run_tool click "$(app_pid)" "Message")"
  sleep 1
  note "$(run_tool type "Return sends")"
  note "$(run_tool key return shift)"
  note "$(run_tool type "Shift Return is a new line")"
  sleep 1
  shot "$tag-keys-typed-$mode"
  note "$(run_tool key return)"
  sleep 3
  shot "$tag-keys-sent-$mode"
  quit_app
}

scroll() {
  note "scroll $2 over $1: $(run_tool scroll "$(app_pid)" "$1" "$2")"
}

new_agent() {
  local mode="$1" tag="$2" w="$3" h="$4" full="${5:-}" agent="$created_agent" name="$created_name"
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  shot "$tag-list-$mode"
  if press "New agent" AXButton; then
    sleep 3
    shot "$tag-new-agent-$mode"
    [ -n "$full" ] && run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-new-agent.txt"
    note "name: $(run_tool click "$(app_pid)" "Name" AXText)"
    note "$(run_tool type "Отдел продаж")"
    sleep 1
    press "Shuffle" || true
    sleep 1.5
    shot "$tag-new-agent-name-$mode"
    scroll "Shuffle" 150
    sleep 1.5
    shot "$tag-new-agent-end-$mode"
    press "Cancel" || true
    sleep 1.5
  fi
  if [ -z "$agent" ]; then
    note "no created agent in the seed: its chat, call and page skipped"
    quit_app
    return 0
  fi
  open_chat "$agent" chat 3
  shot "$tag-chat-$agent-$mode"
  if [ -n "$full" ] && press "Call $name"; then
    sleep 4
    shot "$tag-call-$agent-$mode"
    press "End call" || true
    sleep 2
    note "ring from $agent: $(ring "$agent" "Посмотри цифры рассылки до обеда")"
    sleep 4
    shot "$tag-incoming-$agent-$mode"
    press "Decline call" || true
    sleep 2
  fi
  if press "Show the agent page"; then
    sleep 2
    shot "$tag-agent-page-$mode"
    [ -n "$full" ] && run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-agent-page-look.txt"
    if press "Change the look of"; then
      sleep 3
      shot "$tag-look-$mode"
      press "Shuffle" || true
      sleep 1.5
      shot "$tag-look-shuffled-$mode"
      press "Cancel" || true
      sleep 1.5
    fi
    scroll "Change the look of" 40
    sleep 1.5
    shot "$tag-agent-page-end-$mode"
    if press "Archive agent"; then
      sleep 2
      shot "$tag-archive-ask-$mode"
      [ -n "$full" ] && run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-archive-ask.txt"
      press "Cancel" || true
      sleep 1.5
    fi
  fi
  note "other windows: $(others)"
  quit_app
}

new_agent_flow() {
  local mode="$1" tag="$2" w="$3" h="$4" made=""
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  if press "New agent" AXButton; then
    sleep 3
    note "name: $(run_tool click "$(app_pid)" "Name" AXText)"
    note "$(run_tool type "Design Desk")"
    scroll "Shuffle" 25
    sleep 1.5
    note "area: $(run_tool click "$(app_pid)" "What it does" AXText)"
    note "$(run_tool type "Следит за дизайн-системой и макетами")"
    sleep 1
    shot "$tag-new-agent-filled-$mode"
    if press "=Create"; then
      sleep 0.3
      shot "$tag-new-agent-creating-$mode"
      sleep 6
      shot "$tag-new-agent-created-$mode"
      if curl -s --max-time 5 "$server/api/dev/state" | jq -e '.agents[] | select(.id == "design-desk")' > /dev/null 2>&1; then
        made=design-desk
      else
        note "design-desk was not created"
      fi
    fi
  fi
  if [ -n "$archived_name" ] && press "New agent" AXButton; then
    sleep 3
    scroll "Shuffle" 150
    sleep 1.5
    shot "$tag-archived-list-$mode"
    if press "Restore $archived_name"; then
      sleep 1.2
      shot "$tag-restored-$mode"
    fi
    sleep 1.5
    press "Cancel" || true
    sleep 2
    shot "$tag-after-restore-$mode"
  fi
  if [ -n "$made" ]; then
    open_chat "$made" chat 3
    if press "Show the agent page"; then
      sleep 2
      scroll "Change the look of" 40
      sleep 1.5
      if press "Archive agent" && sleep 2 && press "=Archive" AXButton; then
        sleep 3
        shot "$tag-archived-done-$mode"
      fi
    fi
  fi
  note "other windows: $(others)"
  quit_app
}

file_link() {
  local result
  result="$(run_tool clickat "$(app_pid)" "$1" 30)"
  note "open $1: $result"
  [[ "$result" == clicked* ]]
}

reveal_link() {
  local label="$1" info wx wy ww wh center y _
  for _ in 1 2 3 4 5 6 7 8; do
    info="$(run_tool window "$process" | head -1)"
    read -r _ wx ww <<< "$info"
    wy="${wx#*,}"
    wx="${wx%,*}"
    wh="${ww#*x}"
    ww="${ww%x*}"
    [ -n "$wh" ] && [ "$wh" -eq "$wh" ] 2>/dev/null || break
    center="$(run_tool center "$(app_pid)" "$label")" || break
    y="${center#* }"
    [ "$y" -eq "$y" ] 2>/dev/null || break
    if [ "$y" -lt $((wy + 100)) ]; then
      run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" 250 > /dev/null
    elif [ "$y" -gt $((wy + wh - 120)) ]; then
      run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" -250 > /dev/null
    else
      break
    fi
    sleep 0.8
  done
  file_link "$label"
}

drag_divider() {
  local tag="$1" mode="$2" at x y
  at="$(run_tool center "$(app_pid)" "Resize the file pane")"
  note "divider: $at"
  read -r x y <<< "$at"
  [ -n "$y" ] && [ "$x" -eq "$x" ] 2>/dev/null || return 1
  run_tool pointer move "$x" "$y" > /dev/null
  sleep 0.3
  run_tool pointer down "$x" "$y" > /dev/null
  for step in 20 40 60 80 100 120 140; do
    run_tool pointer drag "$((x - step))" "$y" > /dev/null
    sleep 0.05
  done
  sleep 0.5
  shot "$tag-file-dragging-$mode"
  run_tool pointer up "$((x - 140))" "$y" > /dev/null
  sleep 1.5
  shot "$tag-file-resized-$mode"
}

files() {
  local mode="$1" tag="$2" w="$3" h="$4" full="${5:-}" agent="${agents[1]:-}" plan="$HOME/crew-snapshot/release-plan.md"
  [ -n "$agent" ] || return 0
  defaults delete "$prefs" crew.mac.filePaneWidth > /dev/null 2>&1 || true
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  shot "$tag-file-chat-$mode"
  if file_link "~/crew-snapshot/release-plan.md"; then
    sleep 2
    shot "$tag-file-md-$mode"
  fi
  if [ -n "$full" ]; then
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-file-md.txt"
    if press "Edit Markdown"; then
      sleep 1.5
      shot "$tag-file-edit-$mode"
      note "editor: $(run_tool click "$(app_pid)" "Markdown text")"
      sleep 0.5
      note "$(run_tool key down command)"
      note "$(run_tool key return)"
      note "$(run_tool type "Проверено на Mac.")"
      sleep 1
      shot "$tag-file-typed-$mode"
      note "$(run_tool key s command)"
      sleep 2
      shot "$tag-file-saved-$mode"
      note "saved file ends with: $(tail -c 80 "$plan" | tr '\n' ' ')"
      press "Preview Markdown" && sleep 1.5 && shot "$tag-file-preview-$mode"
    fi
    drag_divider "$tag" "$mode" || note "divider drag skipped"
    if file_link "~/crew-snapshot/build-report.pdf"; then
      sleep 3
      shot "$tag-file-pdf-$mode"
    fi
    if file_link "~/crew-snapshot/server.log"; then
      sleep 2
      shot "$tag-file-text-$mode"
    fi
    if press "Show the agent page"; then
      sleep 2
      shot "$tag-file-agent-page-$mode"
      run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-file-agent-page.txt"
      press "Hide the agent page" || true
      sleep 1.5
    fi
    press "Back to the previous file" && sleep 1.5 && shot "$tag-file-back-$mode"
    press "Close the file" && sleep 1.5 && shot "$tag-file-closed-$mode"
    note "chats menu: $(run_tool menu "$(app_pid)" Chats | tr '\n' ';')"
    note "file menu: $(run_tool menu "$(app_pid)" File | tr '\n' ';')"
    note "$(run_tool key 2 command)"
    sleep 2.5
    shot "$tag-cmd-2-$mode"
    note "$(run_tool key 1 command)"
    sleep 2.5
    shot "$tag-cmd-1-$mode"
    note "chats menu after: $(run_tool menu "$(app_pid)" Chats | tr '\n' ';')"
    note "$(run_tool key r command)"
    sleep 2.5
    shot "$tag-record-$mode"
    note "other windows: $(others)"
    limit 10 osascript -e "tell application id \"$bundle_id\" to activate" > /dev/null 2>&1 || true
    sleep 0.5
    note "$(run_tool key escape)"
    sleep 1.5
    shot "$tag-record-escape-$mode"
  fi
  quit_app
}

zoom_level() { defaults read "$prefs" crew.mac.zoom 2>/dev/null || echo unset; }

zoom_key() {
  local pressed
  pressed="$(run_tool key "$@")"
  sleep 1.2
  note "$pressed: zoom $(zoom_level)"
}


zoom() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-${agents[0]:-}}" other="${agents[2]:-}"
  [ -n "$agent" ] || return 0
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults delete "$prefs" crew.mac.filePaneWidth > /dev/null 2>&1 || true
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  note "zoom at start: $(zoom_level); view menu: $(run_tool menu "$(app_pid)" View | tr '\n' ';')"
  open_chat "$agent" chat 3
  shot "$tag-zoom-115-$mode"
  note "composer before keys: $(run_tool click "$(app_pid)" "Message")"
  sleep 1
  note "$(run_tool type "Before keys")"
  sleep 1
  shot "$tag-zoom-115-typed-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-zoom-115-typed.txt"
  note "typed before keys in the tree: $(grep -c "Before keys" "$out/ui-tree-$tag-zoom-115-typed.txt")"
  zoom_key minus command
  zoom_key minus command
  shot "$tag-zoom-100-$mode"
  note "composer at 100: $(run_tool click "$(app_pid)" "Message")"
  sleep 1
  note "$(run_tool type "At 100")"
  sleep 1
  shot "$tag-zoom-100-typed-$mode"
  if [ "$mode" = dark ] && reveal_link "~/crew-snapshot/release-plan.md"; then
    sleep 2
    shot "$tag-zoom-100-file-$mode"
    zoom_key equal command
    zoom_key equal command+shift
    for _ in 1 2 3 4; do zoom_key equal command; done
    note "file open while zooming to 150, the app answers: $(run_tool press "$(app_pid)" "Close the file")"
    sleep 1.5
    shot "$tag-zoom-150-file-closed-$mode"
    zoom_key 0 command+shift
    zoom_key minus command
    zoom_key minus command
  fi
  zoom_key equal command
  zoom_key equal command+shift
  for _ in 1 2 3 4; do zoom_key equal command; done
  note "resize at 150: $(run_tool arrange "$(app_pid)" 40 40 1100 760)"
  sleep 2
  shot "$tag-zoom-150-resized-$mode"
  note "resize back: $(run_tool arrange "$(app_pid)" 40 40 "$w" "$h")"
  sleep 2
  note "window at 150: $(run_tool window "$process" | head -1)"
  shot "$tag-zoom-150-$mode"
  if [ -n "$other" ] && [ "$other" != "$agent" ]; then
    note "click $(agent_name "$other") row at 150: $(run_tool click "$(app_pid)" "$(agent_name "$other"),")"
    sleep 2.5
    shot "$tag-zoom-150-row-clicked-$mode"
    open_chat "$agent" chat 3
  fi
  note "composer at 150: $(run_tool click "$(app_pid)" "Message")"
  sleep 1
  note "$(run_tool type "Zoomed in to 150")"
  sleep 1
  shot "$tag-zoom-150-typed-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-zoom-150-typed.txt"
  note "typed text in the tree at 150: $(grep -c "Zoomed in to 150" "$out/ui-tree-$tag-zoom-150-typed.txt")"
  local opened=""
  if reveal_link "~/crew-snapshot/release-plan.md"; then
    opened=1
    sleep 2
    shot "$tag-zoom-150-file-$mode"
    note "file pane width before the drag: $(defaults read "$prefs" crew.mac.filePaneWidth 2>/dev/null || echo unset)"
    drag_divider "$tag-zoom-150" "$mode" || note "divider drag skipped"
    note "file pane width after dragging 140 points: $(defaults read "$prefs" crew.mac.filePaneWidth 2>/dev/null || echo unset)"
  fi
  for _ in 1 2 3 4; do zoom_key equal command; done
  note "window at 200: $(run_tool window "$process" | head -1)"
  shot "$tag-zoom-200-$mode"
  if [ -n "$opened" ]; then
    if press "Close the file"; then
      verdict "zoom-200-with-file-and-text-$mode" pass
      sleep 1.5
    else
      verdict "zoom-200-with-file-and-text-$mode" "FAIL (the app does not answer)"
      limit 30 sample "$(app_pid)" 4 -mayDie -file "$out/$tag-zoom-200-sample.txt" > /dev/null 2>&1 || true
    fi
  elif limit 20 "$tool" tree "$(app_pid)" 2>/dev/null | grep -q "Zoomed in to 150"; then
    verdict "zoom-200-with-text-$mode" pass
  else
    verdict "zoom-200-with-text-$mode" "FAIL (the app does not answer)"
  fi
  shot "$tag-zoom-200-closed-$mode"
  zoom_key 0 command+shift
  shot "$tag-zoom-reset-$mode"
  for _ in 1 2 3 4 5; do zoom_key minus command; done
  shot "$tag-zoom-85-$mode"
  for _ in 1 2 3 4 5 6; do zoom_key equal command; done
  quit_app
  start "$mode-$tag-again" "$w" "$h" || return 1
  note "zoom after relaunch: $(zoom_level)"
  open_chat "$agent" chat 3
  shot "$tag-zoom-130-relaunched-$mode"
  quit_app
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults delete "$prefs" crew.mac.filePaneWidth > /dev/null 2>&1 || true
}

fit_check() {
  local tag="$1" result
  result="$(run_tool fit "$(app_pid)" "Settings" "New agent" "Show the agent page" "Attach" "Message")"
  echo "$result" > "$out/fit-$tag.txt"
  note "fit $tag: $(tr '\n' ';' <<< "$result")"
  if [ "$(tail -1 <<< "$result")" = fits ]; then
    verdict "fits-screen-$tag" pass
  else
    verdict "fits-screen-$tag" "FAIL ($(tail -1 <<< "$result"))"
  fi
}

fit_bare() {
  local tag="$1" result
  result="$(run_tool fit "$(app_pid)" "Settings" "New agent")"
  echo "$result" > "$out/fit-$tag.txt"
  note "fit $tag: $(tr '\n' ';' <<< "$result")"
  if [ "$(tail -1 <<< "$result")" = fits ]; then
    verdict "fits-screen-$tag" pass
  else
    verdict "fits-screen-$tag" "FAIL ($(tail -1 <<< "$result"))"
  fi
}

fit_launch() {
  local mode="$1" tag="$2" agent="${agents[1]:-${agents[0]:-}}"
  quit_app
  note "launch $tag: zoom $(zoom_level), sized $(defaults read "$prefs" crew.mac.windowSized 2>/dev/null || echo unset), saved frame $(defaults read "$prefs" "NSWindow Frame MainSceneWindow" 2>/dev/null || echo unset)"
  launch "$mode-screen-$tag" || return 1
  wait_connected || note "no client connected ($tag)"
  sleep 4
  note "window after launch ($tag): $(run_tool window "$process" | head -1)"
  shot "41-screen-$tag-launch-$mode"
  fit_bare "$tag-at-launch"
  [ -n "$agent" ] && open_chat "$agent" chat 3
  fit_check "$tag"
  shot "41-screen-$tag-$mode"
}

screen_fit() {
  local mode="$1" vx vy vw vh fh zoom_value
  look "$mode"
  quit_app
  note "display for the screen step: $(run_tool display 1600 900 | tail -1)"
  sleep 3
  note "screen: $(run_tool screen | tr '\n' ';')"
  read -r _ vx vy vw vh <<< "$(run_tool screen | grep '^visible')"
  read -r _ _ _ _ fh <<< "$(run_tool screen | grep '^frame')"
  defaults write "$prefs" crew.debug.windowTrace -bool true
  for zoom_value in unset 1.5 2; do
    if [ "$zoom_value" = unset ]; then defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true; else defaults write "$prefs" crew.mac.zoom -float "$zoom_value"; fi
    defaults write "$prefs" crew.mac.windowSized -bool true
    defaults write "$prefs" "NSWindow Frame MainSceneWindow" -string "$vx $vy $vw $vh $vx $vy $vw $vh "
    fit_launch "$mode" "max-$zoom_value"
    defaults delete "$prefs" crew.mac.windowSized > /dev/null 2>&1 || true
    defaults delete "$prefs" "NSWindow Frame MainSceneWindow" > /dev/null 2>&1 || true
    fit_launch "$mode" "fresh-$zoom_value"
  done
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults write "$prefs" crew.mac.windowSized -bool true
  defaults write "$prefs" "NSWindow Frame MainSceneWindow" -string "0 0 1900 1040 0 0 1920 1049 "
  fit_launch "$mode" "big-unset"
  note "arrange to the visible frame: $(run_tool arrange "$(app_pid)" "$vx" "$((fh - vy - vh))" "$vw" "$vh")"
  sleep 2
  fit_check "arranged-unset"
  note "quit: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  sleep 3
  fit_launch "$mode" "relaunched-unset"
  note "hide: $(limit 20 osascript -e "tell application \"System Events\" to set visible of process \"$process\" to false" 2>&1)"
  sleep 2
  open -a "$app"
  sleep 3
  fit_check "unhidden-unset"
  shot "41-screen-unhidden-$mode"
  note "display while running: $(run_tool display 1280 720 | tail -1)"
  sleep 4
  fit_check "display-1280x720-unset"
  shot "41-screen-display-1280-$mode"
  note "display back: $(run_tool display 1600 900 | tail -1)"
  sleep 4
  fit_check "display-back-unset"
  shot "41-screen-display-back-$mode"
  quit_app
  defaults delete "$prefs" crew.debug.windowTrace > /dev/null 2>&1 || true
  defaults delete "$prefs" "NSWindow Frame MainSceneWindow" > /dev/null 2>&1 || true
  note "display after the screen step: $(run_tool display 1920 1200 | tail -1)"
  sleep 3
}

maximised_frame() {
  local vx vy vw vh
  read -r _ vx vy vw vh <<< "$(run_tool screen | grep '^visible')"
  defaults write "$prefs" "NSWindow Frame MainSceneWindow" -string "$vx $vy $vw $vh $vx $vy $vw $vh "
}

fill_window() {
  local vx vy vw vh fh
  read -r _ vx vy vw vh <<< "$(run_tool screen | grep '^visible')"
  read -r _ _ _ _ fh <<< "$(run_tool screen | grep '^frame')"
  note "arrange to the visible frame: $(run_tool arrange "$(app_pid)" "$vx" "$((fh - vy - vh))" "$vw" "$vh")"
}

screen_diag() {
  local mode="$1" prefix="$2" agent="${agents[1]:-${agents[0]:-}}"
  note "screen ($prefix): $(run_tool screen | tr '\n' ';')"
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults write "$prefs" crew.mac.windowSized -bool true
  maximised_frame
  fit_launch "$mode" "$prefix-max-unset"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$prefix-max-unset.txt"
  note "quit: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  sleep 3
  fit_launch "$mode" "$prefix-relaunched-unset"
  quit_app
  defaults write "$prefs" crew.mac.zoom -float 1.5
  maximised_frame
  fit_launch "$mode" "$prefix-max-1.5"
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  quit_app
  defaults delete "$prefs" crew.mac.windowSized > /dev/null 2>&1 || true
  defaults delete "$prefs" "NSWindow Frame MainSceneWindow" > /dev/null 2>&1 || true
  fit_launch "$mode" "$prefix-fresh-unset"
  quit_app
  maximised_frame
  launch "$mode-screen-$prefix-early" || return 1
  sleep 0.6
  note "early arrange: $(run_tool arrange "$(app_pid)" 100 100 1000 600)"
  sleep 0.6
  fill_window
  wait_connected || true
  sleep 4
  [ -n "$agent" ] && open_chat "$agent" chat 3
  fit_check "$prefix-early-resize"
  shot "41-screen-$prefix-early-resize-$mode"
  open -a Finder
  sleep 2
  note "inactive arrange: $(run_tool arrange "$(app_pid)" 100 100 1000 600)"
  sleep 1
  fill_window
  sleep 2
  open -a "$app"
  sleep 3
  fit_check "$prefix-inactive-resize"
  shot "41-screen-$prefix-inactive-resize-$mode"
  note "$(run_tool setattr "$(app_pid)" AXMinimized true)"
  sleep 3
  note "$(run_tool setattr "$(app_pid)" AXMinimized false)"
  sleep 3
  fit_check "$prefix-unminimised"
  shot "41-screen-$prefix-unminimised-$mode"
  note "$(run_tool setattr "$(app_pid)" AXFullScreen true)"
  sleep 5
  fit_check "$prefix-full-screen"
  shot "41-screen-$prefix-full-screen-$mode"
  note "quit in full screen: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  sleep 3
  launch "$mode-screen-$prefix-full-again" || return 1
  wait_connected || true
  sleep 6
  note "window after the full-screen relaunch: $(run_tool window "$process" | head -1)"
  fit_check "$prefix-full-screen-relaunched"
  shot "41-screen-$prefix-full-screen-relaunched-$mode"
  note "$(run_tool setattr "$(app_pid)" AXFullScreen false)"
  sleep 5
  fit_check "$prefix-full-screen-left"
  shot "41-screen-$prefix-full-screen-left-$mode"
  quit_app
}

screen_events() {
  local mode="$1" watch="$2" id="$3" agent="${agents[1]:-${agents[0]:-}}" holder=""
  quit_app
  if [ "$watch" = off ]; then defaults write "$prefs" crew.debug.noHostWatch -bool true; else defaults delete "$prefs" crew.debug.noHostWatch > /dev/null 2>&1 || true; fi
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults write "$prefs" crew.mac.windowSized -bool true
  maximised_frame
  fit_launch "$mode" "ev-$watch-launch"
  note "$(run_tool setmode "$id" 1470 956 1470)"
  sleep 4
  fit_check "ev-$watch-scale-1x"
  shot "41-screen-ev-$watch-scale-1x-$mode"
  note "$(run_tool setmode "$id" 1470 956 2940)"
  sleep 4
  fit_check "ev-$watch-scale-2x"
  shot "41-screen-ev-$watch-scale-2x-$mode"
  note "$(run_tool setmode "$id" 1280 832 1280)"
  sleep 4
  fit_check "ev-$watch-mode-1280"
  shot "41-screen-ev-$watch-mode-1280-$mode"
  note "$(run_tool setmode "$id" 1470 956 2940)"
  sleep 4
  fit_check "ev-$watch-mode-back"
  shot "41-screen-ev-$watch-mode-back-$mode"
  note "display sleep: $(pmset displaysleepnow 2>&1)"
  sleep 6
  note "wake: $(caffeinate -u -t 2 2>&1)"
  sleep 5
  fit_check "ev-$watch-display-wake"
  shot "41-screen-ev-$watch-display-wake-$mode"
  quit_app
}

screen_reopen() {
  local mode="$1" watch="$2" zoom_value="$3" agent="${agents[1]:-${agents[0]:-}}" tag
  tag="re-$watch-$zoom_value"
  quit_app
  if [ "$watch" = off ]; then defaults write "$prefs" crew.debug.noHostWatch -bool true; else defaults delete "$prefs" crew.debug.noHostWatch > /dev/null 2>&1 || true; fi
  if [ "$zoom_value" = unset ]; then defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true; else defaults write "$prefs" crew.mac.zoom -float "$zoom_value"; fi
  defaults write "$prefs" crew.mac.windowSized -bool true
  maximised_frame
  fit_launch "$mode" "$tag-launch"
  note "$(run_tool closewindow "$(app_pid)")"
  sleep 3
  note "after closing: pid $(app_pid), windows $(run_tool windows | grep -c "^$process ")"
  open -a "$app"
  sleep 5
  note "window after reopening: $(run_tool window "$process" | head -1)"
  shot "41-screen-$tag-reopened-launch-$mode"
  [ -n "$agent" ] && open_chat "$agent" chat 3
  fit_check "$tag-reopened"
  shot "41-screen-$tag-reopened-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-reopened.txt"
  note "$(run_tool key w command)"
  sleep 3
  note "after command-w: pid $(app_pid), windows $(run_tool windows | grep -c "^$process ")"
  [ -n "$agent" ] && open_chat "$agent" chat 5
  note "window after the link: $(run_tool window "$process" | head -1)"
  fit_check "$tag-link-reopened"
  shot "41-screen-$tag-link-reopened-$mode"
  quit_app
}

screen_vars() {
  local mode="$1" z vx vy vw vh
  read -r _ vx vy vw vh <<< "$(run_tool screen | grep '^visible')"
  defaults write "$prefs" crew.mac.windowSized -bool true
  defaults write "$prefs" crew.debug.noHostWatch -bool true
  for z in 0.85 1 1.3 1.65 1.8 2; do
    defaults write "$prefs" crew.mac.zoom -float "$z"
    maximised_frame
    fit_launch "$mode" "var-zoom-$z"
  done
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults write "$prefs" crew.theme -string dark
  maximised_frame
  fit_launch "$mode" "var-theme-dark"
  defaults write "$prefs" crew.theme -string light
  limit 30 osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true' > /dev/null 2>&1
  fit_launch "$mode" "var-theme-light-on-dark"
  limit 30 osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to false' > /dev/null 2>&1
  defaults write "$prefs" crew.theme -string system
  defaults write "$prefs" crew.mac.filePaneWidth -float 520
  fit_launch "$mode" "var-file-pane-width"
  defaults write "$prefs" "NSWindow Frame MainSceneWindow" -string "$vx $((vy - 120)) $vw $((vh + 120)) $vx $vy $vw $vh "
  fit_launch "$mode" "var-frame-taller"
  defaults write "$prefs" "NSWindow Frame MainSceneWindow" -string "$vx $((vy - 120)) $((vw + 200)) $((vh + 160)) $vx $vy $vw $vh "
  fit_launch "$mode" "var-frame-larger"
  maximised_frame
  defaults write "$prefs" crew.serverURL -string "ws://127.0.0.1:9/ws"
  fit_launch "$mode" "var-offline"
  defaults write "$prefs" crew.serverURL -string "$socket"
  defaults write com.apple.dock autohide -bool false && killall Dock 2>/dev/null || true
  sleep 3
  note "screen with the Dock: $(run_tool screen | tr '\n' ';')"
  fit_launch "$mode" "var-dock-shown"
  defaults write com.apple.dock autohide -bool true && killall Dock 2>/dev/null || true
  sleep 3
  defaults delete "$prefs" crew.debug.noHostWatch > /dev/null 2>&1 || true
  quit_app
}

screen_background() {
  local mode="$1" flag="$2" zoom_value="$3" tag
  tag="bg$flag-$zoom_value"
  quit_app
  defaults write "$prefs" crew.debug.noHostWatch -bool true
  if [ "$zoom_value" = unset ]; then defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true; else defaults write "$prefs" crew.mac.zoom -float "$zoom_value"; fi
  defaults write "$prefs" crew.mac.windowSized -bool true
  maximised_frame
  open -a Finder
  sleep 2
  open "$flag" -n -a "$app" --stdout "$out/app-$mode-screen-$tag.out.log" --stderr "$out/app-$mode-screen-$tag.err.log"
  sleep 8
  note "launched with $flag: pid $(app_pid), window $(run_tool window "$process" | head -1)"
  shot "41-screen-$tag-background-$mode"
  open -a "$app"
  sleep 4
  note "window after activating ($tag): $(run_tool window "$process" | head -1)"
  shot "41-screen-$tag-launch-$mode"
  fit_bare "$tag-at-launch"
  quit_app
}

screen_tile() {
  local mode="$1" zoom_value="$2" tag vx vy vw vh
  tag="tile-$zoom_value"
  read -r _ vx vy vw vh <<< "$(run_tool screen | grep '^visible')"
  quit_app
  defaults write "$prefs" crew.debug.noHostWatch -bool true
  if [ "$zoom_value" = unset ]; then defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true; else defaults write "$prefs" crew.mac.zoom -float "$zoom_value"; fi
  defaults write "$prefs" crew.mac.windowSized -bool true
  defaults write "$prefs" "NSWindow Frame MainSceneWindow" -string "200 200 1000 600 $vx $vy $vw $vh "
  launch "$mode-screen-$tag" || return 1
  wait_connected || true
  sleep 4
  note "window before Fill ($tag): $(run_tool window "$process" | head -1)"
  note "window menu: $(run_tool menu "$(app_pid)" Window | tr '\n' ';')"
  note "$(run_tool pressmenu "$(app_pid)" Window Fill)"
  sleep 3
  note "window after Fill ($tag): $(run_tool window "$process" | head -1)"
  fit_bare "$tag-filled"
  shot "41-screen-$tag-filled-$mode"
  note "quit: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  sleep 3
  note "saved frame after Fill: $(defaults read "$prefs" "NSWindow Frame MainSceneWindow" 2>/dev/null)"
  fit_launch "$mode" "$tag-relaunched"
  note "quit: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  sleep 3
  fit_launch "$mode" "$tag-relaunched-again"
  quit_app
}

screen_stall() {
  local mode="$1" which="$2"
  quit_app
  defaults write "$prefs" crew.debug.noHostWatch -bool true
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults write "$prefs" crew.mac.windowSized -bool true
  defaults write "$prefs" "crew.debug.$which" -float 2.5
  maximised_frame
  fit_launch "$mode" "$which-max"
  note "quit: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  sleep 3
  fit_launch "$mode" "$which-relaunched"
  defaults delete "$prefs" "crew.debug.$which" > /dev/null 2>&1 || true
  quit_app
}

screen_diagnose() {
  local mode="$1" holder vid
  look "$mode"
  quit_app
  defaults write "$prefs" crew.debug.windowTrace -bool true
  note "display 1x: $(run_tool display 1600 900 | tail -1)"
  sleep 3
  "$tool" hidpi 1470 956 900 > "$out/hidpi.txt" 2>&1 &
  holder=$!
  sleep 8
  note "hidpi: $(tr '\n' ';' < "$out/hidpi.txt")"
  note "windows: $(run_tool windows | tr '\n' ';')"
  if grep -q '^ready' "$out/hidpi.txt"; then
    screencapture -x "$out/41-screen-hidpi-empty.png"
    vid="$(grep '^ready' "$out/hidpi.txt" | awk '{print $2}')"
    screen_tile "$mode" unset
    screen_tile "$mode" 1.3
    screen_stall "$mode" stallBefore
    screen_stall "$mode" stallAfter
    defaults delete "$prefs" crew.debug.noHostWatch > /dev/null 2>&1 || true
    defaults delete "$prefs" crew.debug.noHostWatch > /dev/null 2>&1 || true
  fi
  kill "$holder" 2> /dev/null || true
  sleep 3
  defaults delete "$prefs" crew.debug.windowTrace > /dev/null 2>&1 || true
  defaults delete "$prefs" "NSWindow Frame MainSceneWindow" > /dev/null 2>&1 || true
  note "display after the screen step: $(run_tool display 1920 1200 | tail -1)"
  sleep 3
}

reply_failed=""

verdict() {
  note "check $1: $2"
  case "$1" in
    double-click-*|single-click-no-reply-*|reply-*|escape-drops-reply-*)
      [[ "$2" == FAIL* ]] && reply_failed+=" $1"
      ;;
  esac
  return 0
}

seen() { [[ "$(run_tool frame "$(app_pid)" "$1")" != "not found"* ]]; }

folders() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="$folder_agent" link="$folder_link" name
  if [ -z "$agent" ] || [ -z "$link" ]; then
    note "no folder link in the seed: folders skipped"
    return 0
  fi
  name="$(agent_name "$agent")"
  defaults delete "$prefs" crew.mac.filePaneWidth > /dev/null 2>&1 || true
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  note "folders $tag $mode: link $link"
  if file_link "$link"; then
    sleep 3
    shot "$tag-folder-$mode"
  fi
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-folder.txt"
  if seen "=Workspace" && seen "=research" && seen "=plan.md"; then verdict folder-link-opens-tree pass; else verdict folder-link-opens-tree FAIL; fi
  press "=research" || true
  sleep 2.5
  shot "$tag-folder-expanded-$mode"
  if seen "=interviews.md" && seen "=survey.csv"; then verdict subfolder-expands pass; else verdict subfolder-expands FAIL; fi
  press "=interviews.md" || true
  sleep 3
  shot "$tag-folder-file-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-folder-file.txt"
  if seen "Back to the previous file" && seen "Interviews, December" && ! seen "=survey.csv"; then verdict file-opens-from-tree pass; else verdict file-opens-from-tree FAIL; fi
  if press "=More"; then
    sleep 1.2
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-folder-file-menu.txt"
    if press "=Show in Folder"; then
      sleep 3
      shot "$tag-folder-show-in-folder-$mode"
      if seen "=survey.csv" && ! seen "Interviews, December"; then verdict show-in-folder-opens-folder pass; else verdict show-in-folder-opens-folder FAIL; fi
      press "Back to the previous file" || true
      sleep 2
    else
      verdict show-in-folder-opens-folder FAIL
      note "$(run_tool key escape)"
      sleep 1
    fi
  fi
  press "Back to the previous file" || true
  sleep 2
  shot "$tag-folder-back-$mode"
  if seen "=interviews.md" && seen "=survey.csv" && seen "=research"; then verdict back-returns-to-tree pass; else verdict back-returns-to-tree FAIL; fi
  press "=Workspace" || true
  sleep 3
  shot "$tag-workspace-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-workspace.txt"
  if seen "=Projects" && seen "=$(agent_name "${agents[0]:-}")"; then verdict workspace-crumb-lists-places pass; else verdict workspace-crumb-lists-places FAIL; fi
  if press "=Projects"; then
    sleep 2.5
    shot "$tag-workspace-projects-$mode"
  fi
  press "Close the folder" || true
  sleep 1.5
  if press "Show the agent page"; then
    sleep 2
    if press "Files of $name"; then
      sleep 3
      shot "$tag-agent-files-$mode"
      run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-agent-files.txt"
    fi
  fi
  note "view menu: $(run_tool menu "$(app_pid)" View | tr '\n' ';')"
  press "Close the folder" || true
  sleep 1
  note "$(run_tool key e command+shift)"
  sleep 3
  shot "$tag-files-key-$mode"
  quit_app
}

select_text() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-}" at x y width height x0 y0 x1 step copied menu moved
  [ -n "$agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  shot "$tag-select-opened-$mode"
  local info wx wy ww wh
  info="$(run_tool window "$process" | head -1)"
  read -r _ wx ww <<< "$info"
  wy="${wx#*,}"
  wx="${wx%,*}"
  wh="${ww#*x}"
  ww="${ww%x*}"
  if [ -n "$wh" ] && [ "$wh" -eq "$wh" ] 2>/dev/null; then
    note "$(run_tool wheel "$((wx + ww - 6))" "$((wy + wh / 2))" 3000)"
    sleep 1
  fi
  shot "$tag-select-chat-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-select.txt"
  at="$(run_tool frame "$(app_pid)" "Собрал Mac-версию")"
  note "report text: $at"
  read -r x y width height _ <<< "$at"
  if [ -n "$height" ] && [ "$width" -eq "$width" ] 2>/dev/null; then
    x0=$((x + 12))
    y0=$((y + 14))
    x1=$((x + width * 45 / 100))
    printf '' | pbcopy
    run_tool pointer move "$x0" "$y0" > /dev/null
    sleep 0.3
    run_tool pointer down "$x0" "$y0" > /dev/null
    for step in 1 2 3 4 5 6 7 8 9 10; do
      run_tool pointer drag "$((x0 + (x1 - x0) * step / 10))" "$((y0 + 18 * step / 10))" > /dev/null
      sleep 0.04
    done
    sleep 0.3
    shot "$tag-select-dragging-$mode"
    run_tool pointer up "$x1" "$((y0 + 18))" > /dev/null
    sleep 0.6
    shot "$tag-select-dragged-$mode"
    note "$(run_tool key c command)"
    sleep 0.6
    copied="$(pbpaste)"
    note "copied after the drag: [$(printf '%s' "$copied" | head -c 400 | tr '\n' '|')]"
    if [[ "$copied" == Собрал* && "$copied" != *TestFlight* ]]; then verdict drag-copies-part pass; else verdict drag-copies-part FAIL; fi
    printf '' | pbcopy
    run_tool pointer rightdown "$((x0 + 30))" "$y0" > /dev/null
    sleep 0.1
    run_tool pointer rightup "$((x0 + 30))" "$y0" > /dev/null
    sleep 1.2
    shot "$tag-select-right-click-$mode"
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-select-right-click.txt"
    if grep -qi 'AXMenuItem.* Reply | reply' "$out/ui-tree-$tag-select-right-click.txt"; then
      verdict right-click-shows-reply-menu pass
      note "$(run_tool key down)"
      note "$(run_tool key down)"
      note "$(run_tool key return)"
      sleep 0.8
      menu="$(pbpaste)"
      note "copied by the menu: [$(printf '%s' "$menu" | head -c 400 | tr '\n' '|')]"
      if [ -n "$copied" ] && [ "$menu" = "$copied" ]; then verdict menu-copy-takes-selection pass; else verdict menu-copy-takes-selection FAIL; fi
    else
      verdict right-click-shows-reply-menu FAIL
      grep -n 'AXMenu' "$out/ui-tree-$tag-select-right-click.txt" | head -20 >> "$notes"
      note "$(run_tool key escape)"
      sleep 0.8
    fi
    note "$(run_tool clicks "$((x0 + 30))" "$y0" 2)"
    sleep 1
    shot "$tag-select-double-click-$mode"
    if reply_shown; then verdict double-click-replies pass; else verdict double-click-replies FAIL; fi
    note "$(run_tool key escape)"
    note "$(run_tool wheel "$((x0 + 60))" "$((y0 + 20))" -80)"
    sleep 1
    shot "$tag-select-scrolled-$mode"
    moved="$(run_tool frame "$(app_pid)" "Собрал Mac-версию")"
    note "report text after the scroll: $moved"
    read -r _ after _ <<< "$moved"
    if [ -z "$after" ] || ! [ "$after" -eq "$after" ] 2>/dev/null; then
      verdict wheel-scrolls-chat "not checkable: $moved"
    elif [ "$after" -lt "$((y - 25))" ]; then
      verdict wheel-scrolls-chat pass
    else
      verdict wheel-scrolls-chat "FAIL (or the chat fits the window)"
    fi
  fi
  if reveal_link "~/crew-snapshot/release-plan.md"; then
    sleep 2
    shot "$tag-select-file-link-$mode"
    if press "Close the file"; then verdict file-link-opens-pane pass; sleep 1.5; else verdict file-link-opens-pane FAIL; fi
  else
    verdict file-link-opens-pane FAIL
  fi
  quit_app
}

labelled() {
  local needle="$1" pick="${2:-min}" tree found
  tree="$(mktemp)"
  for _ in 1 2 3; do
    run_tool tree "$(app_pid)" > "$tree"
    if found="$(awk -v needle="$needle" -v pick="$pick" '
      {
        i = index($0, "] ")
        if (i == 0) next
        if (index(substr($0, i + 2), needle) != 1) next
        if (!match($0, /\[-?[0-9]+,-?[0-9]+ [0-9]+x[0-9]+\]/)) next
        split(substr($0, RSTART + 1, RLENGTH - 2), box, /[ ,x]/)
        w = box[3] + 0
        if (best == "" || (pick == "min" && w < bw) || (pick == "max" && w > bw)) { best = box[1] " " box[2] " " box[3] " " box[4]; bw = w }
      }
      END { if (best == "") exit 2; print best }' "$tree")"; then
      rm -f "$tree"
      echo "$found"
      return 0
    fi
    sleep 1
  done
  mv "$tree" "$out/ui-tree-not-found-$(date +%H%M%S).txt"
  echo "not found: $needle"
  return 1
}

reply_shown() {
  local found
  found="$(run_tool frame "$(app_pid)" "=Cancel reply")"
  [ -n "$found" ] && [[ "$found" != "not found"* ]]
}

reply_sent() {
  local agent="$1" text="$2" row=""
  for _ in $(seq 1 20); do
    row="$(db "SELECT json_extract(body_json, '\$.replyTo.id') FROM messages WHERE agent_id = ? AND role = 'andrei' AND json_extract(body_json, '\$.text') = ? ORDER BY id DESC LIMIT 1" "$agent" "$text")"
    if [ -n "$row" ] && [ "$row" != none ] && [ "$row" != null ]; then
      echo "$row"
      return 0
    fi
    sleep 0.5
  done
  echo "${row:-none}"
  return 1
}

replies() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-}" info wx wy ww wh row rx rw at x y width height x0 y0 bx focused copied original quoted typed mine
  [ -n "$agent" ] || return 0
  look "$mode"
  run_tool pointer move 10 "$((h + 80))" > /dev/null
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  info="$(run_tool window "$process" | head -1)"
  read -r _ wx ww <<< "$info"
  wy="${wx#*,}"
  wx="${wx%,*}"
  wh="${ww#*x}"
  ww="${ww%x*}"
  if ! [ "$wh" -eq "$wh" ] 2>/dev/null; then
    verdict "double-click-text-replies-$mode" "FAIL (not checkable: no window $info)"
    quit_app
    return 0
  fi
  note "$(run_tool wheel "$((wx + ww - 6))" "$((wy + wh / 2))" 3000)"
  sleep 1
  shot "$tag-reply-chat-$mode"
  row="$(labelled "Собрал Mac-версию" max)"
  at="$(labelled "Собрал Mac-версию" min)"
  note "report row: $row, text: $at"
  read -r rx _ rw _ <<< "$row"
  read -r x y width height <<< "$at"
  if ! [ "$width" -eq "$width" ] 2>/dev/null || ! [ "$rw" -eq "$rw" ] 2>/dev/null; then
    verdict "double-click-text-replies-$mode" "FAIL (not checkable: no report text, $at)"
    quit_app
    return 0
  fi
  x0=$((x + 40))
  y0=$((y + 14))
  bx=$((rx + rw * 4 / 5))
  note "$(run_tool clicks "$x0" "$y0" 1)"
  sleep 1.2
  if reply_shown; then verdict "single-click-no-reply-$mode" FAIL; note "$(run_tool key escape)"; sleep 0.6; else verdict "single-click-no-reply-$mode" pass; fi
  printf '' | pbcopy
  note "$(run_tool clicks "$x0" "$y0" 2)"
  sleep 1.2
  shot "$tag-reply-text-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-reply-text.txt"
  if reply_shown; then verdict "double-click-text-replies-$mode" pass; else verdict "double-click-text-replies-$mode" FAIL; fi
  focused="$(run_tool focused "$(app_pid)")"
  note "focused after the double click: $focused"
  if [[ "$focused" == AXText*Message* ]]; then verdict "reply-focuses-composer-$mode" pass; else verdict "reply-focuses-composer-$mode" "FAIL ($focused)"; fi
  note "$(run_tool key c command)"
  sleep 0.6
  copied="$(pbpaste)"
  if [ -z "$copied" ]; then verdict "double-click-leaves-no-selection-$mode" pass; else verdict "double-click-leaves-no-selection-$mode" "FAIL (copied [$(printf '%s' "$copied" | head -c 200 | tr '\n' '|')])"; fi
  note "$(run_tool key escape)"
  sleep 0.8
  if reply_shown; then
    verdict "escape-drops-reply-$mode" FAIL
    press "=Cancel reply" || true
    sleep 0.8
  else
    verdict "escape-drops-reply-$mode" pass
  fi
  note "beside the bubble: $bx,$y0 (row $rx..$((rx + rw)), text $x..$((x + width)), window $wx..$((wx + ww)))"
  note "$(run_tool clicks "$bx" "$y0" 2)"
  sleep 1.2
  shot "$tag-reply-beside-$mode"
  if reply_shown; then verdict "double-click-beside-replies-$mode" pass; else verdict "double-click-beside-replies-$mode" FAIL; fi
  original="$(db "SELECT id FROM messages WHERE agent_id = ? AND role = 'agent' AND body_json LIKE ? ORDER BY id LIMIT 1" "$agent" "%Собрал Mac-версию%")"
  typed="Reply by double click $mode"
  focused="$(run_tool focused "$(app_pid)")"
  [[ "$focused" == AXText*Message* ]] || note "composer: $(run_tool click "$(app_pid)" "Message")"
  note "$(run_tool type "$typed")"
  sleep 0.5
  note "$(run_tool key return)"
  quoted="$(reply_sent "$agent" "$typed")"
  note "sent reply quotes $quoted, the report is $original"
  if [ -n "$original" ] && [ "$original" != none ] && [ "$quoted" = "$original" ]; then verdict "reply-sends-quote-$mode" pass; else verdict "reply-sends-quote-$mode" FAIL; fi
  sleep 2
  shot "$tag-reply-sent-$mode"
  at="$(labelled "$typed" max)"
  note "own message row: $at"
  read -r x y width height <<< "$at"
  if [ "$width" -eq "$width" ] 2>/dev/null; then
    note "$(run_tool clicks "$((x + width - 120))" "$((y + height - 16))" 2)"
    sleep 1.2
    shot "$tag-reply-own-$mode"
    mine="$(run_tool frame "$(app_pid)" "Reply to yourself")"
    note "own reply bar: $mine"
    if [ -n "$mine" ] && [[ "$mine" != "not found"* ]]; then verdict "double-click-own-message-replies-$mode" pass; else verdict "double-click-own-message-replies-$mode" FAIL; fi
    note "$(run_tool key escape)"
  else
    verdict "double-click-own-message-replies-$mode" "not checkable: no own message ($at)"
  fi
  note "other windows: $(others)"
  quit_app
}

voice_of() {
  node --no-warnings -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    console.log(db.prepare("SELECT voice_id FROM agents WHERE id = ?").get(process.argv[2])?.voice_id ?? "");
  ' "${CREW_HOME:-}/crew.sqlite" "$1" 2>/dev/null
}

has_label() { run_tool tree "$(app_pid)" | grep -qF "$1"; }

voices() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[0]:-}" before pick pick_id after
  [ -n "$agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  if ! press "Show the agent page"; then
    verdict voice-row-on-page "FAIL (no agent page)"
    quit_app
    return 0
  fi
  sleep 2
  has_label "Change the voice of" || { scroll "Edits the name and character" 30; sleep 1.5; }
  shot "$tag-voice-page-$mode"
  before="$(voice_of "$agent")"
  note "voice of $agent before: $before"
  if [ "$before" = Jbte7ht1CqapnZvc4KpK ]; then pick="Marina"; pick_id=ymDCYd8puC7gYjxIamPt; else pick="Kari"; pick_id=Jbte7ht1CqapnZvc4KpK; fi
  if ! press "Change the voice of"; then
    verdict voice-row-on-page FAIL
    quit_app
    return 0
  fi
  verdict voice-row-on-page pass
  sleep 2.5
  shot "$tag-voice-sheet-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-voice-sheet.txt"
  if grep -q "Play the River sample" "$out/ui-tree-$tag-voice-sheet.txt" && grep -q "$pick, Female" "$out/ui-tree-$tag-voice-sheet.txt"; then verdict voice-sheet-lists-voices pass; else verdict voice-sheet-lists-voices FAIL; fi
  if press "Play the $pick sample"; then
    sleep 0.6
    shot "$tag-voice-playing-$mode"
    if has_label "Stop the $pick sample"; then verdict voice-sample-plays-at-once pass; else verdict voice-sample-plays-at-once FAIL; fi
    sleep 10
    if has_label "Play the $pick sample"; then verdict voice-sample-ends pass; else verdict voice-sample-ends FAIL; fi
  else
    verdict voice-sample-plays-at-once "FAIL (no play button)"
  fi
  if press "English"; then
    sleep 1
    press "Play the $pick sample" > /dev/null
    sleep 0.6
    shot "$tag-voice-playing-english-$mode"
    if has_label "Stop the $pick sample"; then verdict voice-sample-english pass; else verdict voice-sample-english FAIL; fi
    press "Stop the $pick sample" > /dev/null || true
    press "Russian" > /dev/null || true
  fi
  if press "=$pick, Female"; then
    for _ in $(seq 1 20); do
      after="$(voice_of "$agent")"
      [ "$after" = "$pick_id" ] && break
      sleep 0.5
    done
    note "voice of $agent after: $after"
    if [ "$after" = "$pick_id" ]; then verdict voice-choice-saved pass; else verdict voice-choice-saved FAIL; fi
    sleep 1
    shot "$tag-voice-picked-$mode"
  else
    verdict voice-choice-saved "FAIL (no row for $pick)"
  fi
  press "Done" || true
  sleep 1.5
  shot "$tag-voice-page-after-$mode"
  if has_label "Change the voice of" && run_tool tree "$(app_pid)" | grep -q "$pick"; then verdict voice-page-shows-choice pass; else verdict voice-page-shows-choice FAIL; fi
  quit_app
}

sheets() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-}" info wx wy ww wh at x y width height
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  if press "Settings" AXButton; then
    sleep 2.5
    shot "$tag-sheet-settings-$mode"
    press "=Done" || note "$(run_tool key escape)"
    sleep 1.5
  fi
  if press "New agent" AXButton; then
    sleep 3
    shot "$tag-sheet-new-agent-$mode"
    if [ "$tag" = 25-wide ]; then
      note "arrange: $(run_tool arrange "$(app_pid)" 40 40 1100 700)"
      sleep 2
      shot "$tag-sheet-new-agent-window-resized-$mode"
      note "arrange: $(run_tool arrange "$(app_pid)" 40 40 "$w" "$h")"
      sleep 2
    fi
    press "Cancel" || true
    sleep 1.5
  fi
  if [ -n "$question_agent" ] && [ -n "$question_id" ]; then
    open_chat "$question_agent" "$question_id" 4
    shot "$tag-sheet-answer-$mode"
    note "$(run_tool key escape)"
    sleep 1.5
  fi
  [ -n "$agent" ] || { quit_app; return 0; }
  open_chat "$agent" chat 3
  info="$(run_tool window "$process" | head -1)"
  read -r _ wx ww <<< "$info"
  wy="${wx#*,}"
  wx="${wx%,*}"
  wh="${ww#*x}"
  ww="${ww%x*}"
  if [ -n "$wh" ] && [ "$wh" -eq "$wh" ] 2>/dev/null; then
    note "$(run_tool wheel "$((wx + ww - 6))" "$((wy + wh / 2))" 3000)"
    sleep 1
  fi
  at="$(run_tool frame "$(app_pid)" "Собрал Mac-версию")"
  read -r x y width height _ <<< "$at"
  if [ -n "$height" ] && [ "$width" -eq "$width" ] 2>/dev/null; then
    run_tool pointer rightdown "$((x + 40))" "$((y + 14))" > /dev/null
    sleep 0.1
    run_tool pointer rightup "$((x + 40))" "$((y + 14))" > /dev/null
    sleep 1.2
    note "$(run_tool key down)"
    note "$(run_tool key down)"
    note "$(run_tool key down)"
    note "$(run_tool key return)"
    sleep 2
    shot "$tag-sheet-select-text-$mode"
    press "=Done" || note "$(run_tool key escape)"
    sleep 1.5
  else
    note "report text not found: $at"
  fi
  if press "Show the agent page"; then
    sleep 2
    if press "Edits the name and character"; then
      sleep 2
      shot "$tag-sheet-name-character-$mode"
      press "Cancel" || true
      sleep 1.5
    fi
    if press "Change the look of"; then
      sleep 3
      shot "$tag-sheet-look-$mode"
      press "Cancel" || true
      sleep 1.5
    fi
  fi
  note "other windows: $(others)"
  quit_app
}

crash_report() {
  local tag="$1" report
  sleep 3
  report="$(find "$HOME/Library/Logs/DiagnosticReports" -name 'Crew*.ips' -newer "$out/.before-$tag" 2>/dev/null | head -1)"
  if [ -n "$report" ]; then
    cp "$report" "$out/crash-$tag.ips"
    note "crash report: crash-$tag.ips"
  else
    note "no crash report for $tag"
  fi
  note "last fatal error: $(grep -h "Fatal error" "$out"/app-*.err.log 2>/dev/null | tail -1)"
}

other_answer_click() {
  local where="$1" mode="$2" tag="$3" clicked
  touch "$out/.before-$tag-$where"
  clicked="$(run_tool click "$(app_pid)" "Other answer" AXButton)"
  note "click Other answer ($where): $clicked"
  sleep 3
  if [ -z "$(app_pid)" ]; then
    verdict "other-answer-$where-$mode" "FAIL (the app quit)"
    crash_report "$tag-$where"
    return 1
  fi
  shot "$tag-other-answer-$where-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-other-answer-$where.txt"
  if grep -q "Yes · " "$out/ui-tree-$tag-other-answer-$where.txt"; then
    verdict "other-answer-$where-$mode" pass
  else
    verdict "other-answer-$where-$mode" "FAIL (no answer sheet)"
  fi
  press "Close" AXButton && sleep 1.5
}

other_answer() {
  local mode="$1" tag="$2" w="$3" h="$4"
  [ -n "$question_agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$question_agent" chat 3
  shot "$tag-question-chat-$mode"
  if other_answer_click chat "$mode" "$tag" && press "Waiting for you"; then
    sleep 2
    other_answer_click waiting "$mode" "$tag"
  fi
  quit_app
}

db() {
  node --no-warnings -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const row = db.prepare(process.argv[2]).get(...process.argv.slice(3));
    console.log(row ? Object.values(row).map((value) => value ?? "null").join(" ") : "none");
  ' "${CREW_HOME:-}/crew.sqlite" "$@" 2>&1
}

file_row() { db "SELECT mime, size, message_id FROM files WHERE name = ? ORDER BY created_at DESC LIMIT 1" "$1"; }

sent_file() {
  local name="$1" row=""
  for _ in $(seq 1 20); do
    row="$(file_row "$name")"
    local message
    read -r _ _ message <<< "$row"
    if [ -n "${message:-}" ] && [ "$message" != null ]; then
      echo "$row"
      return 0
    fi
    sleep 0.5
  done
  echo "${row:-none}"
  return 1
}

hover_row() {
  local label="$1" shot_name="$2" at x y
  at="$(run_tool center "$(app_pid)" "$label")"
  note "row $label: $at"
  read -r x y <<< "$at"
  [ -n "$y" ] && [ "$x" -eq "$x" ] 2>/dev/null || return 1
  run_tool pointer move "$((x - 20))" "$y" > /dev/null
  sleep 0.2
  run_tool pointer move "$x" "$y" > /dev/null
  sleep 0.6
  shot "$shot_name"
}

attach() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[4]:-${agents[0]:-}}" hovered="${agents[0]:-}" dir="$HOME/crew-snapshot/attach" zip csv before after prompt row at x y
  [ -n "$agent" ] || return 0
  mkdir -p "$dir"
  zip="$dir/report-$tag.zip"
  csv="$HOME/Documents/table-$tag.csv"
  mkdir -p "$HOME/Documents"
  (cd "$here" && /usr/bin/zip -q -j "$zip" mac-snapshot.sh) || head -c 30000 /dev/urandom > "$zip"
  printf 'id,value\n1,42\n' > "$csv"
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  if [ -n "$hovered" ] && [ "$hovered" != "$agent" ]; then
    hover_row "$(agent_name "$hovered")," "$tag-hover-row-$mode" || note "hover over a row skipped"
  fi
  hover_row "$(agent_name "$agent")," "$tag-hover-selected-$mode" || note "hover over the selected row skipped"
  hover_row "Waiting for you" "$tag-hover-inbox-$mode" || true
  run_tool pointer move 5 5 > /dev/null

  open -R "$zip"
  sleep 2.5
  note "finder copy: $(run_tool key c command)"
  sleep 1
  note "pasteboard: $(limit 10 osascript -l JavaScript -e 'ObjC.import("AppKit"); ObjC.deepUnwrap($.NSPasteboard.generalPasteboard.types).join(",")' 2>&1)"
  limit 10 osascript -e "tell application id \"$bundle_id\" to activate" > /dev/null 2>&1 || true
  sleep 1
  note "composer: $(run_tool click "$(app_pid)" "Message")"
  sleep 0.5
  note "$(run_tool key v command)"
  sleep 3
  shot "$tag-attach-pasted-$mode"
  note "pasted file: $(file_row "$(basename "$zip")")"
  note "$(run_tool key return)"
  if row="$(sent_file "$(basename "$zip")")"; then verdict paste-finder-file-sends pass; else verdict paste-finder-file-sends "FAIL ($row)"; fi
  sleep 1
  shot "$tag-attach-pasted-sent-$mode"

  note "$(run_tool key a command+shift)"
  sleep 3
  shot "$tag-attach-panel-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-attach-panel.txt"
  at="$(run_tool center "$(app_pid)" "$(basename "$csv")")"
  note "picked row: $at"
  read -r x y <<< "$at"
  if [ -n "$y" ] && [ "$x" -eq "$x" ] 2>/dev/null; then
    note "$(run_tool clicks "$x" "$y" 2)"
  else
    note "$(run_tool type "$csv")"
    sleep 1.5
    shot "$tag-attach-goto-$mode"
    note "$(run_tool key return)"
    sleep 1.5
    note "$(run_tool key return)"
  fi
  sleep 3
  shot "$tag-attach-picked-$mode"
  if [ -n "$(file_row "$(basename "$csv")" | grep -v none)" ]; then :; else
    press "=Open" AXButton || true
    sleep 2
  fi
  if [ "$(file_row "$(basename "$csv")")" = none ]; then
    note "nothing picked, closing the panel: $(run_tool key escape)"
    sleep 1.5
  fi
  note "picked file: $(file_row "$(basename "$csv")")"
  note "composer: $(run_tool click "$(app_pid)" "Message")"
  sleep 0.5
  note "$(run_tool key return)"
  if row="$(sent_file "$(basename "$csv")")"; then verdict attach-file-menu-sends pass; else verdict attach-file-menu-sends "FAIL ($row)"; fi
  sleep 1
  shot "$tag-attach-picked-sent-$mode"

  before="$(db "SELECT count(*) FROM messages WHERE agent_id = ? AND role <> 'agent'" "$agent")"
  note "$(run_tool key r command)"
  sleep 2.5
  prompt="$(pgrep -x UserNotificationCenter | head -1)"
  if [ -n "$prompt" ]; then
    run_tool tree "$prompt" > "$out/ui-tree-$tag-mic-prompt.txt"
    note "microphone prompt: $(run_tool press "$prompt" "=Allow" || run_tool press "$prompt" "=OK")"
    sleep 2
    limit 10 osascript -e "tell application id \"$bundle_id\" to activate" > /dev/null 2>&1 || true
  fi
  sleep 2
  shot "$tag-record-$mode"
  note "$(run_tool key return)"
  sleep 4
  shot "$tag-record-return-$mode"
  after="$(db "SELECT count(*) FROM messages WHERE agent_id = ? AND role <> 'agent'" "$agent")"
  if [ "$after" -gt "$before" ] 2>/dev/null; then
    verdict return-sends-voice pass
  else
    verdict return-sends-voice "not checkable or FAIL: his messages $before -> $after (see $tag-record-$mode: the microphone may not start on the runner)"
    note "$(run_tool key escape)"
  fi
  note "other windows: $(others)"
  quit_app
}

hang_dump() {
  local tag="$1" pid stamp report
  pid="$(app_pid)"
  [ -n "$pid" ] || return 0
  stamp="$(date +%H%M%S)"
  shot "hang-$tag-$stamp"
  limit 120 sample "$pid" 3 10 -mayDie -file "$out/hang-$tag-$stamp-sample.txt" > "$out/hang-$tag-$stamp-sample.log" 2>&1 || note "sample of the hung app failed"
  limit 90 log show --last 3m --style compact --predicate "process == \"$process\"" 2>&1 | tail -c 3000000 > "$out/hang-$tag-$stamp-log.txt"
  touch "$out/.before-hang-$stamp"
  kill -ABRT "$pid" 2>/dev/null || true
  report=""
  for _ in $(seq 1 60); do
    report="$(find "$HOME/Library/Logs/DiagnosticReports" -name 'Crew*.ips' -newer "$out/.before-hang-$stamp" 2>/dev/null | head -1)"
    [ -n "$report" ] && break
    sleep 1
  done
  if [ -n "$report" ]; then
    sleep 2
    cp "$report" "$out/hang-$tag-$stamp.ips"
    note "crash report of the hung app: hang-$tag-$stamp.ips"
  else
    note "no crash report of the hung app"
  fi
  quit_app
}

alive() {
  local pid answer
  pid="$(app_pid)"
  [ -n "$pid" ] || { echo "the app quit"; return 1; }
  answer="$(run_tool ping "$pid" 3)" && return 0
  sleep 1
  answer="$(run_tool ping "$pid" 5)" && return 0
  echo "$answer"
  return 1
}

loop_warnings() {
  limit 120 log show --start "$1" --style compact --predicate "process == \"$process\" AND eventMessage CONTAINS \"multiple times per frame\"" 2>/dev/null | grep -c "multiple times per frame"
}

his_messages() { db "SELECT count(*) FROM messages WHERE agent_id = ? AND role <> 'agent'" "$1"; }

uploaded() {
  local query="$1" want="$2" count
  for _ in $(seq 1 24); do
    count="$(db "$query")"
    [ "$count" -ge "$want" ] 2>/dev/null && return 0
    sleep 0.25
  done
  return 1
}

send_one() {
  local kind="$1" i="$2" tag="$3" name images
  case "$kind" in
    file)
      name="send-$tag-$i.zip"
      head -c $((3000 + i * 97)) /dev/urandom > "$sends_dir/$name"
      run_tool copyfile "$sends_dir/$name" > /dev/null
      sleep 0.5
      run_tool key v command > /dev/null
      uploaded "SELECT count(*) FROM files WHERE name = '$name'" 1 || { echo "no upload of $name"; return 1; }
      ;;
    image)
      images="$(db "SELECT count(*) FROM files WHERE name LIKE 'Pasted image%'")"
      run_tool copyimage 1400 900 "$i" > /dev/null
      sleep 0.5
      run_tool key v command > /dev/null
      uploaded "SELECT count(*) FROM files WHERE name LIKE 'Pasted image%'" $((images + 1)) || { echo "no upload of the pasted image"; return 1; }
      ;;
    text)
      run_tool type "Plain send $i" > /dev/null
      ;;
  esac
  sleep 0.3
}

stall_summary() {
  sort -n "$1" | awk '{ v[NR] = $1 } END { if (NR == 0) { print "no sends"; exit } over100 = 0; over250 = 0; over1000 = 0; for (i = 1; i <= NR; i++) { if (v[i] > 100) over100++; if (v[i] > 250) over250++; if (v[i] > 1000) over1000++ } printf "median %d ms, p90 %d ms, worst %d ms, over 100 ms %d, over 250 ms %d, over 1 s %d of %d sends\n", v[int((NR + 1) / 2)], v[int(NR * 0.9) > 0 ? int(NR * 0.9) : 1], v[NR], over100, over250, over1000, NR }'
}

sends() {
  local mode="$1" tag="$2" w="$3" h="$4" rounds="${SEND_ROUNDS:-6}" agent="${agents[4]:-${agents[0]:-}}" i kind failed sent=0 hangs=0 missed=0 before after since warnings watch worst stalls answer
  [ -n "$agent" ] || return 0
  sends_dir="$HOME/Library/Containers/$bundle_id/Data/tmp/crew-sends"
  [ -d "$HOME/Library/Containers/$bundle_id" ] || sends_dir="$HOME/crew-snapshot/sends"
  mkdir -p "$sends_dir"
  stalls="$out/sends-$tag-$mode.tsv"
  : > "$stalls"
  look "$mode"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  note "composer: $(run_tool click "$(app_pid)" "Message")"
  sleep 0.5
  before="$(his_messages "$agent")"
  for i in $(seq 1 "$rounds"); do
    for kind in file image text; do
      if [ $((i % 4)) -eq 0 ] && [ "$kind" = image ]; then
        run_tool wheel "$((40 + w * 3 / 5))" "$((40 + h * 2 / 5))" "$((300 + i * 40))" 10 16 > /dev/null
        sleep 0.4
      fi
      if ! failed="$(send_one "$kind" "$i" "$tag")"; then
        missed=$((missed + 1))
        note "send $i $kind: $failed"
        run_tool key escape > /dev/null
        note "composer: $(run_tool click "$(app_pid)" "Message")"
        continue
      fi
      sent=$((sent + 1))
      if watch="$(run_tool sendwatch "$(app_pid)" 1.5)"; then
        worst="$(echo "$watch" | awk '{ print $2 }')"
        echo "$worst $i $kind" >> "$stalls"
        [ "${worst:-0}" -gt 250 ] 2>/dev/null && note "send $i $kind: $watch"
        sleep "0.$(( (i * 7) % 10 ))"
        continue
      fi
      note "send $i $kind: $watch"
      if answer="$(alive)"; then
        echo "10000 $i $kind" >> "$stalls"
        continue
      fi
      hangs=$((hangs + 1))
      note "send $i $kind: the app hung ($answer)"
      hang_dump "$tag-$i-$kind"
      start "$mode-$tag-again-$i" "$w" "$h" || return 1
      open_chat "$agent" chat 3
      note "composer: $(run_tool click "$(app_pid)" "Message")"
      sleep 0.5
    done
    [ "$i" -eq 1 ] && shot "$tag-sends-first-$mode"
  done
  sleep 2
  shot "$tag-sends-done-$mode"
  after="$(his_messages "$agent")"
  quit_app
  warnings="$(loop_warnings "$since")"
  note "sends $mode: $sent sent, $missed not pasted, his messages $before -> $after, $hangs hangs, $warnings 'multiple times per frame' lines in the app's log"
  note "sends $mode main thread after Return: $(stall_summary "$stalls")"
  if [ "$hangs" -gt 0 ]; then
    verdict "sends-no-hang-$mode" "FAIL ($hangs of $sent sends hung the app)"
  else
    verdict "sends-no-hang-$mode" "pass ($sent sends)"
  fi
  if [ "${warnings:-0}" -gt 0 ] 2>/dev/null; then
    verdict "sends-no-update-loop-$mode" "FAIL ($warnings lines)"
  else
    verdict "sends-no-update-loop-$mode" pass
  fi
  if awk '$1 > 1000 { found = 1 } END { exit found ? 0 : 1 }' "$stalls"; then
    verdict "sends-main-thread-$mode" "FAIL (a send blocked it for more than 1 s: $(sort -rn "$stalls" | head -3 | tr '\n' ';'))"
  else
    verdict "sends-main-thread-$mode" "pass (worst $(sort -rn "$stalls" | head -1 | awk '{ print $1 }') ms)"
  fi
}

switches() {
  local mode="$1" tag="$2" w="$3" h="$4" rounds="${SWITCH_ROUNDS:-12}" gaps=(0.05 0.3 0.8 0.15 1.2 0.5) rows=() names=() needles=() agent name dx dy rest i k focused answer since cycles warnings logs switched=0 hangs=0 misses=0
  look "$mode"
  since="$(date '+%Y-%m-%d %H:%M:%S')"
  start "$mode-$tag" "$w" "$h" || return 1
  for agent in ${agents[@]+"${agents[@]}"}; do
    name="$(agent_name "$agent")"
    [ -n "$name" ] && needles+=("$name,")
  done
  [ "${#needles[@]}" -gt 0 ] || { note "switches $mode: no agents"; quit_app; return 0; }
  while read -r dx dy rest; do
    [[ "$dx" =~ ^-?[0-9]+$ && "$dy" =~ ^-?[0-9]+$ ]] || continue
    rows+=("$dx $dy")
    names+=("${rest%,}")
    [ "${#rows[@]}" -ge 3 ] && break
  done < <(run_tool offsets "$(app_pid)" "$process" "${needles[@]}")
  if [ "${#rows[@]}" -lt 3 ]; then
    verdict "switches-no-hang-$mode" "FAIL (fewer than three sidebar rows found: ${names[*]:-none})"
    quit_app
    return 0
  fi
  for i in 0 1 2; do
    run_tool clickin "$process" ${rows[$i]} > /dev/null
    sleep 2
    focused="$(run_tool focused "$(app_pid)")"
    if [[ "$focused" != AXText*Message* ]]; then
      note "switches: ${names[$i]} opened with the focus on '$focused'; composer: $(run_tool click "$(app_pid)" "Message")"
      sleep 0.5
    fi
    run_tool type "Draft for ${names[$i]} " > /dev/null
    sleep 0.5
  done
  shot "$tag-switches-drafts-$mode"
  for k in $(seq 0 $((rounds * 3 - 1))); do
    i=$((k % 3))
    run_tool clickin "$process" ${rows[$i]} > /dev/null
    sleep "${gaps[$((k % ${#gaps[@]}))]}"
    [ $((k % 4)) -eq 3 ] && run_tool type "x" > /dev/null
    if ! focused="$(run_tool focused "$(app_pid)")" && ! answer="$(alive)"; then
      hangs=$((hangs + 1))
      note "switch $k to ${names[$i]}: the app hung ($answer)"
      hang_dump "$tag-switch-$k"
      break
    fi
    switched=$((switched + 1))
    if [[ "$focused" != *"Draft for ${names[$i]}"* ]]; then
      sleep 0.6
      focused="$(run_tool focused "$(app_pid)")"
      if [[ "$focused" != *"Draft for ${names[$i]}"* ]]; then
        misses=$((misses + 1))
        note "switch $k to ${names[$i]}: the focus is on '$focused'"
      fi
    fi
  done
  [ "$hangs" -eq 0 ] && shot "$tag-switches-done-$mode"
  quit_app
  logs=("$out"/app-"$mode-$tag"*.err.log)
  cycles="$(cat "${logs[@]}" 2>/dev/null | grep -c "AttributeGraph: cycle detected")"
  for i in "${logs[@]}"; do
    [ -f "$i" ] && [ "$(wc -c < "$i")" -gt 20000000 ] && { head -c 5000000 "$i" > "$i.head"; tail -c 1000000 "$i" > "$i.tail"; rm -f "$i"; }
  done
  warnings="$(loop_warnings "$since")"
  note "switches $mode: $switched switches between ${names[*]} with a draft in each composer, $hangs hangs, $misses without the focus in the shown chat's composer, $cycles AttributeGraph cycle lines on stderr, $warnings 'multiple times per frame' lines in the app's log"
  if [ "$hangs" -gt 0 ]; then
    verdict "switches-no-hang-$mode" "FAIL (the app hung after $switched switches)"
  else
    verdict "switches-no-hang-$mode" "pass ($switched switches)"
  fi
  if [ "${cycles:-0}" -gt 0 ] 2>/dev/null; then
    verdict "switches-no-graph-cycle-$mode" "FAIL ($cycles lines)"
  else
    verdict "switches-no-graph-cycle-$mode" pass
  fi
  if [ "$misses" -gt 0 ]; then
    verdict "switches-focus-follows-$mode" "FAIL ($misses of $switched switches)"
  else
    verdict "switches-focus-follows-$mode" pass
  fi
  if [ "${warnings:-0}" -gt 0 ] 2>/dev/null; then
    verdict "switches-no-update-loop-$mode" "FAIL ($warnings lines)"
  else
    verdict "switches-no-update-loop-$mode" pass
  fi
}

steps="${SNAPSHOT_STEPS:-all}"
want() { [ "$steps" = all ] || [[ ",$steps," == *",$1,"* ]]; }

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

if want screen; then
  screen_diagnose light
fi
if want zoom; then
  zoom dark 33-wide 1470 920
  zoom light 34-default "$width" "$height"
fi
if want overview; then
  overview light
  overview dark
fi
if want chats; then
  chats light
  chats dark
fi
if want question; then
  other_answer dark 22-wide 1470 920
  other_answer light 23-default "$width" "$height"
fi
if want select; then
  select_text dark 20-wide 1470 560
  select_text light 21-narrow 1000 520
fi
if want reply; then
  replies light 39-default "$width" "$height"
  replies dark 40-wide 1470 920
fi
if want attach; then
  attach light 24-default "$width" "$height"
  attach dark 28-wide 1470 920
fi
if want sends; then
  sends light 35-default "$width" "$height"
  sends dark 36-wide 1470 920
fi
if want switches; then
  switches light 37-default "$width" "$height"
  switches dark 38-wide 1470 920
fi
if want call; then
  call dark 07-wide 1470 920
  call light 08-default "$width" "$height"
  call light 09-narrow 900 600
fi
if want keys; then
  keys dark 10-wide 1470 920
  keys light 11-default "$width" "$height"
fi
if want files; then
  files dark 12-wide 1470 920 full
  files light 13-narrow 900 600 full
  files light 14-wide 1470 920
  files dark 15-narrow 900 600
fi
if want folders; then
  folders dark 31-wide 1470 920
  folders light 32-narrow 900 600
fi
if want voice; then
  voices dark 29-wide 1470 920
  voices light 30-narrow 900 600
fi
if want sheets; then
  sheets dark 25-wide 1470 920
  sheets light 26-default "$width" "$height"
  sheets light 27-narrow 900 600
fi
if want agents; then
  new_agent dark 16-wide 1470 920 full
  new_agent light 17-default "$width" "$height" full
  new_agent light 18-narrow 900 600
  new_agent_flow light 19-default "$width" "$height"
fi
look light

limit 180 log show --style compact --last 15m --predicate "process == \"$process\"" > "$out/app-unified.log" 2>&1 || true
ls -1 "$out" | tee -a "$notes"
if [ -n "$reply_failed" ]; then
  note "reply checks failed:$reply_failed"
  exit 1
fi
