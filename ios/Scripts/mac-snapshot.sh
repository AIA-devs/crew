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
  local extra=("${@:4}")
  if [ "${#extra[@]}" -gt 0 ]; then
    launch "$tag" --args "${extra[@]}" || return 1
  else
    launch "$tag" || return 1
  fi
  if ! wait_connected; then
    note "no client after launch with the saved address ($tag); relaunching with -crew.serverURL"
    quit_app
    launch "$tag-args" --args -crew.serverURL "$socket" ${extra[@]+"${extra[@]}"} || return 1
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
  pressed="$(run_tool press "$(app_pid)" "Tasks, ")"
  note "tasks: $pressed"
  if [[ "$pressed" == pressed* || "$pressed" == clicked* ]]; then
    sleep 3
    shot "02-tasks-$mode"
    [ "$mode" = light ] && run_tool tree "$(app_pid)" > "$out/ui-tree-tasks.txt"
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

show_page() {
  if seen "=Hide the agent page"; then
    note "agent page already open"
    return 0
  fi
  press "Show the agent page"
}

hide_page() {
  seen "=Show the agent page" && return 0
  press "Hide the agent page" && sleep 1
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
  if show_page; then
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
  if show_page; then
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
    if show_page; then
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

chat_x() {
  local wx="$1" ww="$2" cx cw
  read -r cx _ cw _ <<< "$(run_tool frame "$(app_pid)" "=Message")"
  if [ "${cw:-x}" -eq "${cw:-x}" ] 2>/dev/null; then echo $((cx + cw / 2)); else echo $((wx + ww * 2 / 3)); fi
}

bring() {
  local label="$1" wx wy ww wh sx by y h last="" down=0 top stuck=""
  for _ in $(seq 1 70); do
    read -r wx wy ww wh <<< "$(gif_window)"
    [ "${wh:-x}" -eq "${wh:-x}" ] 2>/dev/null || return 1
    sx="$(chat_x "$wx" "$ww")"
    by=$((wy + wh / 2))
    read -r _ y _ h _ <<< "$(run_tool frame "$(app_pid)" "$label")"
    if ! [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null; then
      last=""
      if [ "$down" -lt 6 ] && seen "$jump_label"; then
        down=$((down + 1))
        run_tool wheel "$sx" "$by" -20000 60 > /dev/null
      else
        down=6
        top="$(run_tool rows "$(app_pid)" | head -1)"
        [ -n "$top" ] && [ "$top" = "$stuck" ] && break
        stuck="$top"
        run_tool wheel "$sx" "$by" "$((wh * 2 / 5))" > /dev/null
      fi
    elif [ "$y" -ge $((wy + 120)) ] && { [ "$y" -le $((by - 40)) ] || [ $((y + h)) -le $((wy + wh - 120)) ]; }; then
      return 0
    elif [ "$y" = "$last" ]; then
      note "$label stays at $y"
      return 0
    else
      last="$y"
      run_tool wheel "$sx" "$by" "$((wy + 180 - y))" 20 > /dev/null
    fi
    sleep 0.6
  done
  note "$label did not come into view: ${y:-not found}"
  return 1
}

reveal_link() {
  bring "$1" || true
  [ "${2:-}" = peek ] && return 0
  file_link "$1"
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
    if show_page; then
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

reply_failed=""
screen_failed=""
jump_failed=""
health_failed=""
composer_failed=""
look_ocr=""
look_caret=""
page_failed=""
secret_failed=""
picture_failed=""
hit_failed=""
gif_failed=""
drafts_failed=""
behind_failed=""
video_failed=""
document_failed=""
search_failed=""

verdict() {
  note "check $1: $2"
  case "$1" in
    double-click-*|triple-click-*|single-click-no-reply-*|reply-*|escape-drops-reply-*)
      [[ "$2" == FAIL* ]] && reply_failed+=" $1"
      ;;
    fits-screen-*)
      [[ "$2" == FAIL* ]] && screen_failed+=" $1"
      ;;
    jump-*)
      [[ "$2" == FAIL* ]] && jump_failed+=" $1"
      ;;
    health-*)
      [[ "$2" == FAIL* ]] && health_failed+=" $1"
      ;;
    composer-*)
      [[ "$2" == FAIL* ]] && composer_failed+=" $1"
      ;;
    page-*)
      [[ "$2" == FAIL* ]] && page_failed+=" $1"
      ;;
    flock-*)
      [[ "$2" == FAIL* ]] && flock_failed+=" $1"
      ;;
    secret-*)
      [[ "$2" == FAIL* ]] && secret_failed+=" $1"
      ;;
    picture-*)
      [[ "$2" == FAIL* ]] && picture_failed+=" $1"
      ;;
    behind-*)
      [[ "$2" == FAIL* ]] && behind_failed+=" $1"
      ;;
    draft-*)
      [[ "$2" == FAIL* ]] && drafts_failed+=" $1"
      ;;
    hit-*)
      [[ "$2" == FAIL* ]] && hit_failed+=" $1"
      ;;
    gif-*)
      [[ "$2" == FAIL* ]] && gif_failed+=" $1"
      ;;
    video-*)
      [[ "$2" == FAIL* ]] && video_failed+=" $1"
      ;;
    document-*)
      [[ "$2" == FAIL* ]] && document_failed+=" $1"
      ;;
    search-*)
      [[ "$2" == FAIL* ]] && search_failed+=" $1"
      ;;
  esac
  return 0
}

fit_check() {
  local tag="$1" result
  shift
  result="$(run_tool fit "$(app_pid)" "$@")"
  echo "$result" > "$out/fit-$tag.txt"
  note "fit $tag: $(tr '\n' ';' <<< "$result")"
  if [ "$(tail -1 <<< "$result")" = fits ]; then
    verdict "fits-screen-$tag" pass
  else
    verdict "fits-screen-$tag" "FAIL ($(tail -1 <<< "$result"))"
  fi
}

maximised_frame() {
  local vx vy vw vh
  read -r _ vx vy vw vh <<< "$(run_tool screen | grep '^visible')"
  defaults write "$prefs" "NSWindow Frame MainSceneWindow" -string "$vx $vy $vw $vh $vx $vy $vw $vh "
}

pane_check() {
  local tag="$1" since="$2" agent="$3" log lines
  sleep 4
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-pane-$tag.txt"
  lines="$(grep -E " · pane: [a-z-]+ · chat $agent · " <<< "$log")"
  note "pane $tag: $(tail -1 <<< "$lines")"
  if [ -z "$lines" ]; then
    verdict "fits-screen-$tag-pane" "FAIL (no pane line for $agent)"
  elif grep -q " · MISMATCH · " <<< "$lines"; then
    verdict "fits-screen-$tag-pane" "FAIL ($(grep -A3 " · MISMATCH · " <<< "$log" | tail -3 | tr '\n' ';'))"
  else
    verdict "fits-screen-$tag-pane" pass
  fi
}

fit_launch() {
  local mode="$1" tag="$2" agent="${agents[1]:-${agents[0]:-}}" other="${agents[2]:-${agents[0]:-}}" since
  shift 2
  quit_app
  note "launch $tag: zoom $(zoom_level), saved frame $(defaults read "$prefs" "NSWindow Frame MainSceneWindow" 2>/dev/null || echo unset)"
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  launch "$mode-screen-$tag" "$@" || return 1
  wait_connected || note "no client connected ($tag)"
  sleep 4
  note "window after launch ($tag): $(run_tool window "$process" | head -1)"
  shot "41-screen-$tag-$mode"
  fit_check "$tag-at-launch" "Settings" "New agent"
  [ -n "$agent" ] || return 0
  note "click $(agent_name "$agent") row ($tag): $(run_tool click "$(app_pid)" "$(agent_name "$agent"),")"
  sleep 3
  fit_check "$tag-chat" "Settings" "New agent" "Hide the agent page" "Attach" "Message" "Record a voice message"
  pane_check "$tag-chat" "$since" "$agent"
  shot "41-screen-$tag-chat-$mode"
  [ "$tag" = max-115 ] || return 0
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  note "click $(agent_name "$other") row ($tag): $(run_tool click "$(app_pid)" "$(agent_name "$other"),")"
  sleep 3
  fit_check "$tag-other-chat" "Hide the agent page" "Attach" "Message" "Record a voice message"
  pane_check "$tag-other-chat" "$since" "$other"
  shot "41-screen-$tag-other-chat-$mode"
  note "agent page closed ($tag): $(run_tool press "$(app_pid)" "Hide the agent page")"
  sleep 2
  fit_check "$tag-page-closed" "Show the agent page" "Attach" "Message" "Record a voice message"
  shot "41-screen-$tag-page-closed-$mode"
  note "agent page ($tag): $(run_tool press "$(app_pid)" "Show the agent page")"
  sleep 1
}

screen_fit() {
  local mode="$1" holder="" ready=""
  look "$mode"
  quit_app
  note "display: $(run_tool display 1600 900 | tail -1)"
  sleep 2
  "$tool" hidpi 1470 956 900 > "$out/hidpi.txt" 2>&1 &
  holder=$!
  for _ in $(seq 1 30); do
    grep -q '^ready' "$out/hidpi.txt" 2>/dev/null && { ready=1; break; }
    sleep 0.5
  done
  sleep 3
  if [ -n "$ready" ]; then
    note "2x display: $(grep '^ready' "$out/hidpi.txt")"
  else
    note "no 2x display ($(tr '\n' ' ' < "$out/hidpi.txt")): the step runs on the 1600 x 900 display"
  fi
  note "screen: $(run_tool screen | tr '\n' ';')"
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults write "$prefs" crew.mac.windowSized -bool true
  maximised_frame
  fit_launch "$mode" "max-115"
  defaults write "$prefs" crew.mac.zoom -float 1.5
  maximised_frame
  fit_launch "$mode" "max-150"
  note "quit: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  sleep 3
  fit_launch "$mode" "relaunched-150"
  defaults delete "$prefs" crew.mac.zoom > /dev/null 2>&1 || true
  defaults delete "$prefs" crew.mac.windowSized > /dev/null 2>&1 || true
  defaults delete "$prefs" "NSWindow Frame MainSceneWindow" > /dev/null 2>&1 || true
  fit_launch "$mode" "fresh-115"
  maximised_frame
  fit_launch "$mode" "root-reset-115" --args -crewResetRootAfter 2
  quit_app
  [ -n "$holder" ] && kill "$holder" 2> /dev/null
  sleep 3
  defaults delete "$prefs" "NSWindow Frame MainSceneWindow" > /dev/null 2>&1 || true
  note "display after the screen step: $(run_tool display 1920 1200 | tail -1)"
  sleep 3
}

app_log() {
  limit 30 node --no-warnings "$here/../../cli/crew.ts" app-log "${2:-400}" --mac --since "$1" 2>&1
}

event_block() {
  awk -v pattern="$1" '
    /^[A-Z][a-z][a-z] [0-9]/ { inside = index($0, pattern) > 0 }
    inside { print }
  '
}

health_check() {
  local name="$1" text="$2" pattern="$3"
  if grep -qE -- "$pattern" <<< "$text"; then
    verdict "$name" pass
  else
    verdict "$name" "FAIL (no line matching: $pattern)"
  fi
}

wait_gone() {
  for _ in $(seq 1 "${1:-80}"); do
    [ -z "$(app_pid)" ] && return 0
    sleep 0.25
  done
  return 1
}

quit_clean() {
  note "quit: $(limit 20 osascript -e "tell application id \"$bundle_id\" to quit" 2>&1)"
  wait_gone 60 || quit_app
}

health_launch() {
  local tag="$1" settle="$2"
  shift 2
  launch "$tag" "$@" || return 1
  wait_connected || note "no client connected ($tag)"
  sleep "$settle"
}

health() {
  local mode="$1" begin since log block
  look "$mode"
  defaults write com.apple.CrashReporter DialogType none
  quit_app
  begin="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  health_launch "$mode-health-clean" 6
  quit_clean
  health_launch "$mode-health-after-quit" 4
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-health-clean.txt"
  health_check "health-launch-logged" "$log" " · launch: Crew [0-9.]+ \\([0-9]+\\) mac · "
  health_check "health-win-fits-at-launch" "$log" "win: launch · fits · zoom "
  health_check "health-win-settled-fits" "$log" "win: settled · fits · "
  health_check "health-previous-quit" "$log" "previous run: quit normally after running "

  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  quit_clean
  health_launch "$mode-health-hang" 12 --args -crewDiagHang 3
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-health-hang.txt"
  block="$(event_block "hang: main thread blocked" <<< "$log")"
  health_check "health-hang-logged" "$block" "hang: main thread blocked for [0-9]+\\.[0-9] s · main thread running"
  health_check "health-hang-stack-names-function" "$block" "crewDiagTestSpin"
  health_check "health-hang-end-logged" "$log" "hang-end: main thread answered after [234]\\.[0-9] s"

  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  quit_clean
  health_launch "$mode-health-hung-kill" 12 --args -crewDiagHang 60
  shot "44-health-hung-$mode"
  note "kill -9 while hung: $(app_pid)"
  pkill -9 -x "$process" || true
  wait_gone 40
  health_launch "$mode-health-after-hung" 4
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-health-hung-kill.txt"
  health_check "health-hang-sample-logged" "$log" "hang-sample: still blocked after [56]\\.[0-9] s"
  block="$(event_block "previous-run: ended while the main thread was hung" <<< "$log")"
  health_check "health-previous-hung" "$block" "previous-run: ended while the main thread was hung for at least [0-9]+(\\.[0-9])? s \\(force quit or killed\\)"
  health_check "health-previous-hung-stack" "$block" "crewDiagTestSpin"

  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  quit_clean
  health_launch "$mode-health-crash" 2 --args -crewDiagCrash YES
  wait_gone 80 || note "the app did not crash within 20 s"
  health_launch "$mode-health-after-crash" 4
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-health-crash.txt"
  block="$(event_block "previous-run: crashed" <<< "$log")"
  health_check "health-previous-crash" "$block" "previous-run: crashed: SIGTRAP "
  health_check "health-previous-crash-ran" "$block" "after running [1-9][0-9]*(\\.[0-9])? s, while active"
  health_check "health-previous-crash-stack" "$block" "crewDiagTestCrash"

  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  quit_clean
  health_launch "$mode-health-exception" 2 --args -crewDiagException YES
  wait_gone 80 || note "the app did not stop on the exception within 20 s"
  health_launch "$mode-health-after-exception" 4
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-health-exception.txt"
  block="$(event_block "previous-run: crashed" <<< "$log")"
  health_check "health-previous-exception" "$block" "previous-run: crashed: SIGABRT "
  health_check "health-previous-exception-text" "$block" "exception: NSInvalidArgumentException: crew diag test exception"

  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  note "kill -9 while idle: $(app_pid)"
  pkill -9 -x "$process" || true
  wait_gone 40
  health_launch "$mode-health-after-kill" 4
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-health-kill.txt"
  health_check "health-previous-vanished" "$log" "previous-run: ended without quitting while [a-z]+ \\(force quit"

  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  quit_clean
  health_launch "$mode-health-root-reset" 7 --args -crewResetRootAfter 2
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-health-root-reset.txt"
  health_check "health-root-moved-logged" "$log" "win: root-moved[^·]* · MISMATCH · "
  health_check "health-root-fixed-logged" "$(sed -n '/win: root-moved/,$p' <<< "$log")" "win: [a-z-]+ · fits · "
  quit_clean

  app_log "$begin" 2000 > "$out/app-log-health.txt"
  note "app-log lines for the health step: $(wc -l < "$out/app-log-health.txt")"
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
  if reveal_link "$link"; then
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
  if show_page; then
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
  hide_page
  shot "$tag-select-opened-$mode"
  local info wx wy ww wh
  info="$(run_tool window "$process" | head -1)"
  read -r _ wx ww <<< "$info"
  wy="${wx#*,}"
  wx="${wx%,*}"
  wh="${ww#*x}"
  ww="${ww%x*}"
  if [ -n "$wh" ] && [ "$wh" -eq "$wh" ] 2>/dev/null; then
    bring "Собрал Mac-версию"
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
    printf '' | pbcopy
    note "$(run_tool clicks "$((x0 + 30))" "$y0" 2)"
    sleep 1
    shot "$tag-select-double-click-$mode"
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-select-double-click.txt"
    note "menus after the double click: $(grep -c 'AXMenu' "$out/ui-tree-$tag-select-double-click.txt")"
    note "$(run_tool key c command)"
    sleep 0.6
    copied="$(pbpaste)"
    note "copied after the double click: [$(printf '%s' "$copied" | head -c 400 | tr '\n' '|')]"
    if reply_shown; then
      verdict double-click-text-selects-word "FAIL (it started a reply)"
      press "=Cancel reply" || true
      sleep 0.8
    elif [ -n "$copied" ] && [[ "$copied" != *[[:space:]]* ]]; then
      verdict double-click-text-selects-word pass
    else
      verdict double-click-text-selects-word FAIL
    fi
    printf '' | pbcopy
    note "$(run_tool clicks "$((x0 + 30))" "$y0" 3)"
    sleep 1
    shot "$tag-select-triple-click-$mode"
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-select-triple-click.txt"
    note "menus after the triple click: $(grep -c 'AXMenu' "$out/ui-tree-$tag-select-triple-click.txt")"
    note "$(run_tool key c command)"
    sleep 0.6
    copied="$(pbpaste)"
    note "copied after the triple click: [$(printf '%s' "$copied" | head -c 400 | tr '\n' '|')]"
    if reply_shown; then
      verdict triple-click-text-selects-paragraph "FAIL (it started a reply)"
      press "=Cancel reply" || true
      sleep 0.8
    elif [[ "$copied" == Собрал* && "$copied" == *раза* && "$copied" != *TestFlight* ]]; then
      verdict triple-click-text-selects-paragraph pass
    else
      verdict triple-click-text-selects-paragraph FAIL
    fi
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

copied() {
  printf '' | pbcopy
  run_tool key c command > /dev/null
  sleep 0.6
  pbpaste
}

drag_text() {
  local x0="$1" y0="$2" x1="$3" y1="$4" hold="${5:-0.2}" name="${6:-}" step
  run_tool pointer move "$x0" "$y0" > /dev/null
  sleep 0.2
  run_tool pointer down "$x0" "$y0" > /dev/null
  for step in 1 2 3 4 5 6 7 8 9 10; do
    run_tool pointer drag "$((x0 + (x1 - x0) * step / 10))" "$((y0 + (y1 - y0) * step / 10))" > /dev/null
    sleep 0.03
  done
  sleep "$hold"
  [ -n "$name" ] && shot "$name"
  run_tool pointer up "$x1" "$y1" > /dev/null
  sleep 0.4
}

place() {
  local rect
  rect="$(run_tool frame "$(app_pid)" "$1")"
  read -r px py pw ph _ <<< "$rect"
  if [ "${px:-x}" -eq "${px:-x}" ] 2>/dev/null && [ "${ph:-x}" -eq "${ph:-x}" ] 2>/dev/null; then return 0; fi
  note "$1: $rect"
  return 1
}

excerpt() { printf '%s' "$1" | head -c 500 | tr '\n\t' '|>'; }

expect_text() {
  local name="$1" got="$2" want failed=""
  shift 2
  for want in "$@"; do
    case "$want" in
      '!'*) [[ "$got" == *"${want#!}"* ]] && failed+=" has «${want#!}»" ;;
      '^'*) [[ "$got" == "${want#^}"* ]] || failed+=" does not start with «${want#^}»" ;;
      '='*) [ "$got" = "${want#=}" ] || failed+=" is not «${want#=}»" ;;
      *) [[ "$got" == *"$want"* ]] || failed+=" lacks «${want}»" ;;
    esac
  done
  note "$name copied [$(excerpt "$got")]"
  if [ -z "$failed" ]; then verdict "$name" pass; else verdict "$name" "FAIL ($failed)"; fi
}

whole_file() {
  local name="$1" file="$2"
  run_tool key a command > /dev/null
  sleep 0.6
  copied > "$out/$name.txt"
  if [ "$(cat "$out/$name.txt")" = "$(cat "$file")" ]; then
    verdict "$name" pass
  else
    verdict "$name" "FAIL ($(wc -lc < "$out/$name.txt" | tr -s ' ') of $(wc -lc < "$file" | tr -s ' '): $(diff "$out/$name.txt" "$file" | head -3 | cut -c1-200 | tr '\n' '|'))"
  fi
}

document_link() {
  place "Лог сервера" || return 1
  run_tool pointer move "$((px + $2))" "$((py + ph * $1 / 100))" > /dev/null
  sleep 0.2
  note "link: $(run_tool clicks "$((px + $2))" "$((py + ph * $1 / 100))" 1)"
}

edit_copy() {
  printf '' | pbcopy
  note "Edit > Copy: $(limit 20 osascript -e "tell application \"System Events\" to tell process \"$process\" to click menu item \"Copy\" of menu 1 of menu bar item \"Edit\" of menu bar 1" 2>&1)" > /dev/null
  sleep 0.6
  pbpaste
}

documents() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-}" folder="$HOME/crew-snapshot" x y width height row at since wx wy ww wh
  [ -n "$agent" ] || return 0
  defaults delete "$prefs" crew.mac.filePaneWidth > /dev/null 2>&1 || true
  look "$mode"
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  if ! file_link "~/crew-snapshot/release-plan.md"; then
    verdict "document-opens-$mode" "FAIL (no link to release-plan.md)"
    quit_app
    return 1
  fi
  sleep 2
  shot "$tag-document-md-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-document-md.txt"
  if place "План релиза 0.1.0"; then
    x="$px"; y="$py"; height="$ph"
    drag_text "$((x + 2))" "$((y + height * 165 / 1000))" "$((x + 150))" "$((y + height * 484 / 1000))" 0.3 "$tag-document-md-dragging-$mode"
    expect_text "document-md-drag-$mode" "$(copied)" "^Что входит в сборку и как проверяем перед TestFlight." "Что сделано" "Файлы открываются сбоку от чата на Mac" "Markdown" "!План релиза" "!PDF и текст"
    screencapture -C -x "$out/$tag-document-md-cursor-$mode.png" || true
    run_tool clicks "$((x + 10))" "$((y + height * 165 / 1000))" 2 > /dev/null
    sleep 0.6
    shot "$tag-document-md-double-click-$mode"
    expect_text "document-md-double-click-$mode" "$(copied)" "=Что"
    sleep 0.6
    run_tool clicks "$((x + 10))" "$((y + height * 165 / 1000))" 3 > /dev/null
    sleep 0.6
    expect_text "document-md-triple-click-$mode" "$(copied)" "=Что входит в сборку и как проверяем перед TestFlight."
    expect_text "document-edit-copy-$mode" "$(edit_copy)" "=Что входит в сборку и как проверяем перед TestFlight."
    run_tool pointer rightdown "$((x + 10))" "$((y + height * 281 / 1000))" > /dev/null
    sleep 0.1
    run_tool pointer rightup "$((x + 10))" "$((y + height * 281 / 1000))" > /dev/null
    sleep 1
    shot "$tag-document-md-right-click-$mode"
    printf '' | pbcopy
    run_tool key down > /dev/null
    run_tool key return > /dev/null
    sleep 0.6
    expect_text "document-right-click-copy-$mode" "$(pbpaste)" "=Что"
    run_tool key escape > /dev/null
    sleep 0.4
    if place "let pane"; then
      drag_text "$((x + 21))" "$((y + height * 964 / 1000))" "$((px + 40))" "$((py + ph / 4))" 0.3 "$tag-document-md-across-$mode"
      expect_text "document-md-across-table-and-code-$mode" "$(copied)" "Отправить в TestFlight" "$(printf 'Платформа\tСборка\tСтатус')" "$(printf 'iPhone\t0.1.0 (22)\tготово')" "let p" "!split.show"
      run_tool clicks "$((px + 30))" "$((py + ph / 4))" 3 > /dev/null
      sleep 0.6
      expect_text "document-md-code-triple-click-$mode" "$(copied)" "=let pane = FilePaneWidth.pane(stored: 0, detail: 1580)"
    else
      verdict "document-md-across-table-and-code-$mode" "FAIL (no code block)"
    fi
    if place "Платформа"; then
      run_tool clicks "$((px + 15))" "$((py + ph / 2))" 2 > /dev/null
      sleep 0.6
      shot "$tag-document-md-cell-$mode"
      expect_text "document-md-table-cell-$mode" "$(copied)" "=iPhone"
    else
      verdict "document-md-table-cell-$mode" "FAIL (no table)"
    fi
    run_tool key a command > /dev/null
    sleep 0.6
    shot "$tag-document-md-all-$mode"
    expect_text "document-md-select-all-$mode" "$(copied)" "^План релиза" "Прогнать swift test" "split.show(file, beside: chat, width: pane)" "Полный лог: server-full.log"
  else
    verdict "document-md-drag-$mode" "FAIL (no text of release-plan.md)"
  fi

  if document_link 12 130 && sleep 2 && place "2026-12-04 14:00:00"; then
    verdict "document-link-opens-$mode" pass
    shot "$tag-document-text-$mode"
    x="$px"; y="$py"; height="$ph"
    row=$((height * 100 / 40))
    drag_text "$((x + 43))" "$((y + row * 150 / 10000))" "$((x + 43 + 70))" "$((y + row * 350 / 10000))" 0.3 "$tag-document-text-dragging-$mode"
    expect_text "document-text-drag-$mode" "$(copied)" "^2026-12-04 14:00:01  INFO  t3: turn started for claude-workers" "14:00:02  DEBUG files: GET /api/fs ~/crew-snapshot/release-plan.md 200 1.8 KB" "2026-12-0" "!14:00:04" "!INFO  push"
    run_tool clicks "$((x + 43))" "$((y + row * 150 / 10000))" 1 > /dev/null
    sleep 0.8
    run_tool clicks "$((x + 43 + 70))" "$((y + row * 350 / 10000))" 1 shift > /dev/null
    sleep 0.6
    expect_text "document-text-shift-click-$mode" "$(copied)" "^2026-12-04 14:00:01  INFO  t3: turn started for claude-workers" "14:00:02  DEBUG files: GET /api/fs ~/crew-snapshot/release-plan.md 200 1.8 KB" "2026-12-0" "!14:00:04" "!INFO  push"
    sleep 0.6
    run_tool clicks "$((x + 196))" "$((y + row * 50 / 10000))" 2 > /dev/null
    sleep 0.6
    shot "$tag-document-text-double-click-$mode"
    expect_text "document-text-double-click-$mode" "$(copied)" "=INFO"
    sleep 0.6
    run_tool clicks "$((x + 196))" "$((y + row * 50 / 10000))" 3 > /dev/null
    sleep 0.6
    expect_text "document-text-triple-click-$mode" "$(copied)" "=2026-12-04 14:00:00  INFO  crew: socket open (web, 1 client)"
    whole_file "document-text-select-all-$mode" "$folder/server.log"
    read -r wx wy ww wh <<< "$(gif_window)"
    drag_text "$((x + 43))" "$((y + row * 150 / 10000))" "$((x + 200))" "$((wy + wh + 20))" 4 "$tag-document-text-autoscroll-$mode"
    expect_text "document-text-drag-scrolls-$mode" "$(copied)" "^2026-12-04 14:00:01" "2026-12-04 14:01:28"
  else
    verdict "document-link-opens-$mode" "FAIL (server.log did not open from the link)"
  fi

  press "Back to the previous file" && sleep 1
  if document_link 50 130; then
    at="$(date +%s)"
    for _ in $(seq 1 40); do place "line 00001" > /dev/null && break; sleep 0.1; done
    note "server-full.log ($(wc -c < "$folder/server-full.log" | tr -d ' ') bytes, 12000 lines) shows its first lines within $(($(date +%s) - at)) s of the click"
    sleep 1
    shot "$tag-document-long-$mode"
    if place "line 00001"; then
      run_tool clicks "$((px + 60))" "$((py + 8))" 1 > /dev/null
      sleep 0.4
      whole_file "document-long-select-all-$mode" "$folder/server-full.log"
      for _ in 1 2 3 4; do run_tool wheel "$((px + 200))" "$((py + 200))" -6000 40 > /dev/null; done
      note "after the wheel: $(run_tool ping "$(app_pid)")"
      shot "$tag-document-long-scrolled-$mode"
    else
      verdict "document-long-select-all-$mode" "FAIL (server-full.log did not open)"
    fi
    press "Back to the previous file" && sleep 1
  else
    verdict "document-long-select-all-$mode" "FAIL (no link to server-full.log)"
  fi
  if document_link 88 118; then
    sleep 2
    shot "$tag-document-line-$mode"
    read -r wx wy ww wh <<< "$(gif_window)"
    if place "*line 06000"; then
      at=$((py + ph * 41 / 80))
      note "line 6000 at $at in the window $wy to $((wy + wh))"
      if [ "$at" -gt "$((wy + wh / 4))" ] && [ "$at" -lt "$((wy + wh * 3 / 4))" ]; then verdict "document-line-in-view-$mode" pass; else verdict "document-line-in-view-$mode" "FAIL (line 6000 at $at, the window is $wy to $((wy + wh)))"; fi
    else
      verdict "document-line-in-view-$mode" "FAIL (line 6000 is not on screen)"
    fi
    press "Back to the previous file" && sleep 1
  else
    verdict "document-line-in-view-$mode" "FAIL (no link to line 6000)"
  fi

  app_log "$since" > "$out/app-log-document-$mode.txt"
  note "hangs in the app's log: $(grep -ciE 'hang|stall' "$out/app-log-document-$mode.txt")"
  quit_app
}

pdf_at() {
  read -r px py <<< "$(awk -v page="$pdf_page" -v x="$1" -v y="$2" 'BEGIN { split(page, at, " "); print int(at[1] + (x + 4) * at[3]), int(at[2] + (y + 4) * at[3]) }')"
}

pdf_drag() {
  local x y
  pdf_at "$1" "$2"
  x="$px"; y="$py"
  pdf_at "$3" "$4"
  drag_text "$x" "$y" "$px" "$py" "${5:-0.3}" "${6:-}"
}

pdf_blank() {
  pdf_at 400 296
  run_tool clicks "$px" "$py" 1 > /dev/null
  sleep 0.8
}

pdf_text() {
  local mode="$1" tag="$2" w="$3" h="$4" name="document-pdf" agent="${agents[1]:-}" wx wy ww wh
  local both=(52 217) unit=(106 234) after=(111 234) files=(136 268)
  local sentence="Both builds passed on the first try after the signing profile was renewed."
  [ -n "$agent" ] || return 0
  defaults delete "$prefs" crew.mac.filePaneWidth > /dev/null 2>&1 || true
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  if ! file_link "~/crew-snapshot/build-report.pdf" || ! sleep 3 || ! place "Resize the file pane"; then
    verdict "$name-opens-$mode" "FAIL (the PDF did not open)"
    quit_app
    return 1
  fi
  shot "$tag-$name-$mode"
  read -r wx wy ww wh <<< "$(gif_window)"
  pdf_page="$(awk -v x="$px" -v y="$py" -v right="$((wx + ww))" 'BEGIN { left = x + 3.2; print left, y + 55.35, (right - left) / 603 }')"
  note "the PDF's page: $pdf_page"

  pdf_drag "${both[@]}" "${unit[@]}" 0.3 "$tag-$name-dragging-$mode"
  expect_text "$name-drag-down-$mode" "$(copied)" "^$sentence" "Unit test" "!431"
  pdf_blank
  expect_text "$name-click-clears-$mode" "$(copied)" "="
  pdf_drag "${unit[@]}" "${both[@]}" 0.3 "$tag-$name-dragging-up-$mode"
  expect_text "$name-drag-up-$mode" "$(copied)" "^$sentence" "Unit test" "!431"

  pdf_blank
  pdf_drag "${both[@]}" "${unit[@]}"
  pdf_drag "${after[@]}" "${both[@]}"
  expect_text "$name-again-from-end-up-$mode" "$(copied)" "^$sentence" "Unit test" "!431"
  pdf_blank
  pdf_drag "${both[@]}" "${unit[@]}"
  pdf_drag "${after[@]}" "${files[@]}" 0.3 "$tag-$name-again-from-end-$mode"
  expect_text "$name-again-from-end-down-$mode" "$(copied)" "!Both builds" "431 passed" "Markdown file" "!saved back"
  pdf_blank
  pdf_drag "${both[@]}" "${unit[@]}"
  pdf_drag "${both[@]}" "${files[@]}" 0.3 "$tag-$name-again-from-start-$mode"
  expect_text "$name-again-from-start-$mode" "$(copied)" "^$sentence" "431 passed" "Markdown file" "!saved back"

  pdf_at 66 217
  run_tool clicks "$px" "$py" 2 > /dev/null
  sleep 0.6
  shot "$tag-$name-double-click-$mode"
  expect_text "$name-double-click-$mode" "$(copied)" "=Both"
  sleep 0.6
  run_tool clicks "$px" "$py" 3 > /dev/null
  sleep 0.6
  shot "$tag-$name-triple-click-$mode"
  expect_text "$name-triple-click-$mode" "$(copied)" "=$sentence"
  expect_text "$name-edit-copy-$mode" "$(edit_copy)" "=$sentence"
  run_tool pointer rightdown "$px" "$py" > /dev/null
  sleep 0.1
  run_tool pointer rightup "$px" "$py" > /dev/null
  sleep 1
  shot "$tag-$name-right-click-$mode"
  printf '' | pbcopy
  run_tool key c > /dev/null
  sleep 0.2
  run_tool key return > /dev/null
  sleep 0.6
  expect_text "$name-right-click-copy-$mode" "$(pbpaste)" "=$sentence"
  run_tool key escape > /dev/null
  sleep 0.4
  run_tool key a command > /dev/null
  sleep 0.6
  shot "$tag-$name-all-$mode"
  expect_text "$name-select-all-$mode" "$(copied)" "Crew build report" "Unit tests: 431 passed" "24. Change 24"
  quit_app
}

jump_label="Scroll to the latest message"

flock_seeded=""
flock_failed=""

flock_seed() {
  [ -n "$flock_seeded" ] && return 0
  flock_seeded=yes
  limit 120 node "$here/seed-snapshot.mjs" --url "$server" --flock --out "$out/flock.json" >> "$out/flock-seed.log" 2>&1 || note "flock seed failed: $(tail -3 "$out/flock-seed.log" | tr '\n' ' ')"
  curl -s --max-time 5 -X POST -H 'content-type: application/json' -d '{}' "$server/api/dev/tree" > "$out/flock-tree.json" || true
  note "flock tree: $(jq -r '"\(.tree.nodes | length) nodes, \(.tree.links | length) links"' "$out/flock-tree.json" 2>/dev/null)"
}

flock_seen() {
  local dump="$1"
  run_tool tree "$(app_pid)" > "$dump"
  grep -q "Миграция отчётов" "$dump" && grep -q "Measure the T3 queries" "$dump"
}

flock_view() {
  local mode="$1" tag="$2" w="$3" h="$4" how="${5:-button}"
  flock_seed
  look "$mode"
  start "$mode-$tag-flock" "$w" "$h" || return 1
  if [ "$how" = keys ]; then
    note "$(run_tool key l command+shift)"
  else
    press "=Flock" || press "Flock" || true
  fi
  sleep 4
  shot "$tag-flock-$mode"
  if flock_seen "$out/ui-tree-flock-$tag-$mode.txt"; then
    verdict "flock-$how-$tag-$mode" "PASS: the Flock shows the seeded sub-agents"
  else
    verdict "flock-$how-$tag-$mode" "FAIL: no seeded sub-agents in the window"
  fi
  if [ "$how" = button ]; then
    local at x y width height
    at="$(run_tool frame "$(app_pid)" "Карта птиц")"
    read -r x y width height _ <<< "$at"
    if [ -n "$height" ] && [ "$width" -eq "$width" ] 2>/dev/null; then
      run_tool pointer rightdown "$((x + width / 2))" "$((y + height / 2))" > /dev/null
      sleep 0.1
      run_tool pointer rightup "$((x + width / 2))" "$((y + height / 2))" > /dev/null
      sleep 1.5
      shot "$tag-flock-menu-$mode"
      note "$(run_tool key escape)"
      sleep 1
      run_tool pointer move "$((x + width / 2 + 3))" "$((y + height / 2 + 2))" > /dev/null
      sleep 0.3
      run_tool pointer move "$((x + width / 2))" "$((y + height / 2))" > /dev/null
      sleep 1
      shot "$tag-flock-hover-$mode"
      note "$(run_tool wheel "$((x + width / 2 + 90))" "$((y + height / 2 + 70))" -240)"
      sleep 1.5
      local moved
      moved="$(run_tool frame "$(app_pid)" "Карта птиц")"
      note "Карта птиц before the wheel: $at, after: $moved"
      if [[ "$moved" =~ ^-?[0-9]+\ -?[0-9]+\  ]] && [ "$moved" != "$at" ]; then
        verdict "flock-wheel-$tag-$mode" "PASS: scrolling moves the board"
      else
        verdict "flock-wheel-$tag-$mode" "FAIL: the board stayed put under the scroll wheel"
      fi
      shot "$tag-flock-scrolled-$mode"
      press "Zoom In" || true
      press "Zoom In" || true
      sleep 1.5
      shot "$tag-flock-zoomed-$mode"
    else
      note "no Карта птиц node: $at"
    fi
  fi
  quit_app
}

newest_bottom() {
  local left="$1"
  run_tool tree "$(app_pid)" | awk -v left="$left" '
    /AXGenericElement \[/ {
      if (!match($0, /\[-?[0-9]+,-?[0-9]+ [0-9]+x[0-9]+\]/)) next
      split(substr($0, RSTART + 1, RLENGTH - 2), box, /[ ,x]/)
      if (box[1] + 0 < left) next
      bottom = box[2] + box[4]
      if (best == "" || bottom > best) best = bottom
    }
    END { if (best == "") exit 2; print best }'
}

chat_place() {
  local attach ax ay newest
  attach="$(run_tool frame "$(app_pid)" "=Attach")"
  read -r ax ay _ <<< "$attach"
  if ! [ "$ay" -eq "$ay" ] 2>/dev/null; then
    echo "unknown no composer"
    return
  fi
  newest="$(newest_bottom "$ax")"
  if ! [ "$newest" -eq "$newest" ] 2>/dev/null; then
    echo "unknown no rows"
    return
  fi
  if [ "$newest" -le $((ay + 4)) ]; then
    echo "bottom newest row ends at $newest, composer at $ay"
  else
    echo "away newest row ends at $newest, composer at $ay"
  fi
}

jump_check() {
  local name="$1" want_button="$2" want_place="$3" place shown=no
  place="$(chat_place)"
  seen "$jump_label" && shown=yes
  note "$name: button $shown ($(run_tool frame "$(app_pid)" "$jump_label")), chat $place"
  if [[ "$place" == unknown* ]]; then
    verdict "$name" "FAIL (not checkable: $place)"
  elif [ "$shown" = "$want_button" ] && [[ "$place" == "$want_place"* ]]; then
    verdict "$name" pass
  else
    verdict "$name" "FAIL (button $shown, chat $place)"
  fi
}

jump() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-}" info wx wy ww wh at cx cy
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
    verdict "jump-click-scrolls-down-$mode" "FAIL (not checkable: no window $info)"
    quit_app
    return 0
  fi
  note "$(run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" -3000)"
  sleep 1.5
  shot "$tag-jump-bottom-$mode"
  jump_check "jump-hidden-at-bottom-$mode" no bottom
  note "$(run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" 3000)"
  sleep 1.5
  shot "$tag-jump-up-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-jump-up.txt"
  jump_check "jump-shown-away-$mode" yes away
  at="$(run_tool center "$(app_pid)" "$jump_label")"
  read -r cx cy <<< "$at"
  if ! [ "$cy" -eq "$cy" ] 2>/dev/null; then
    verdict "jump-click-scrolls-down-$mode" "FAIL (no button: $at)"
    quit_app
    return 0
  fi
  run_tool pointer move "$((cx + 9))" "$((cy + 9))" > /dev/null
  sleep 0.3
  note "click inside the circle beside the arrow: $(run_tool clicks "$((cx + 9))" "$((cy + 9))" 1)"
  sleep 1.5
  shot "$tag-jump-clicked-$mode"
  jump_check "jump-click-scrolls-down-$mode" no bottom
  note "$(run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" 3000)"
  sleep 1.5
  at="$(run_tool center "$(app_pid)" "$jump_label")"
  read -r cx cy <<< "$at"
  if [ "$cy" -eq "$cy" ] 2>/dev/null; then
    note "click on the arrow: $(run_tool clicks "$cx" "$cy" 1)"
    sleep 1.5
    shot "$tag-jump-arrow-clicked-$mode"
    jump_check "jump-arrow-click-scrolls-down-$mode" no bottom
  else
    verdict "jump-arrow-click-scrolls-down-$mode" "FAIL (no button after scrolling up again: $at)"
  fi
  note "$(run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" 3000)"
  sleep 1
  note "$(run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" -6000)"
  sleep 1.5
  shot "$tag-jump-wheeled-down-$mode"
  jump_check "jump-hidden-after-wheel-down-$mode" no bottom
  for _ in 1 2 3 4 5 6 7 8; do
    run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" 5000 > /dev/null
    sleep 0.3
  done
  sleep 1.5
  shot "$tag-jump-far-up-$mode"
  if seen "~/crew-snapshot/server.log"; then
    note "far up ($mode): the newest message is still loaded"
  else
    note "far up ($mode): the newest message is not loaded"
  fi
  at="$(run_tool center "$(app_pid)" "$jump_label")"
  read -r cx cy <<< "$at"
  if [ "$cy" -eq "$cy" ] 2>/dev/null; then
    note "click far up: $(run_tool clicks "$cx" "$cy" 1)"
    sleep 1.5
    shot "$tag-jump-far-clicked-$mode"
    jump_check "jump-far-click-scrolls-down-$mode" no bottom
  else
    verdict "jump-far-click-scrolls-down-$mode" "FAIL (no button far up: $at)"
  fi
  unread_after_switch "$mode" "$tag" "$agent" "$wx" "$wy" "$ww" "$wh"
  quit_app
}

agent_says() {
  curl -s --max-time 5 -X POST "$server/api/dev/agent-message" -H 'content-type: application/json' \
    -d "$(jq -cn --arg agentId "$1" --arg text "$2" '{agentId: $agentId, text: $text}')" > /dev/null || note "agent message to $1 failed: ${2%%$'\n'*}"
}

count_label="1 new messages, scroll down"

arrival_state() {
  local text="$1" at attach y h ay place button=none
  at="$(run_tool frame "$(app_pid)" "$text")"
  attach="$(run_tool frame "$(app_pid)" "=Attach")"
  read -r _ y _ h _ <<< "$at"
  read -r _ ay _ <<< "$attach"
  if [[ "$at" == "not found"* ]]; then
    y=""
    h=""
  fi
  if seen "$count_label"; then
    button=counted
  elif seen "$jump_label"; then
    button=plain
  fi
  if ! [ "${ay:-x}" -eq "${ay:-x}" ] 2>/dev/null; then
    place=unknown
  elif ! [ "${y:-x}" -eq "${y:-x}" ] 2>/dev/null || ! [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null; then
    place=absent
  elif [ $((y + h)) -gt $((ay + 4)) ]; then
    place=below
  elif [ $((y + h)) -lt $((ay - 160)) ]; then
    place=above
  else
    place=bottom
  fi
  note "${text}: ${place} (${at}), composer ${attach}, button ${button}" >&2
  echo "$place $button"
}

arrival_verdict() {
  local name="$1" state="$2"
  shift 2
  local want
  for want in "$@"; do
    if [ "$state" = "$want" ]; then
      verdict "$name" pass
      return 0
    fi
  done
  verdict "$name" "FAIL (message and button: $state)"
}

arrivals() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[3]:-}" info wx wy ww wh sx sy n line text state missed="" at cx cy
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
    verdict "jump-arrivals-followed-$mode" "FAIL (not checkable: no window $info)"
    quit_app
    return 0
  fi
  sx="$(chat_x "$wx" "$ww")"
  sy=$((wy + wh / 2))
  note "$(run_tool wheel "$sx" "$sy" -6000)"
  sleep 1.5
  shot "$tag-arrival-start-$mode"
  jump_check "jump-arrival-start-at-bottom-$mode" no bottom
  for n in $(seq 1 26); do
    text="Arrival $n at the bottom ($mode)"
    if [ $((n % 3)) -eq 0 ]; then
      for line in 2 3 4 5 6 7 8 9; do text+=$'\n'"Line $line of the arrival"; done
    fi
    agent_says "$agent" "$text"
    sleep 1.2
    state="$(arrival_state "Arrival $n at the bottom ($mode)")"
    [ "$state" = "bottom none" ] || missed+=" $n (${state/ /, button })"
    if [ "$n" -le 2 ] || [ $((n % 9)) -eq 0 ] || [ -n "$missed" ]; then
      shot "$tag-arrival-$n-$mode"
    fi
  done
  if [ -z "$missed" ]; then
    verdict "jump-arrivals-followed-$mode" pass
  else
    verdict "jump-arrivals-followed-$mode" "FAIL (not brought into view:$missed)"
  fi

  note "$(run_tool wheel "$sx" "$sy" 3000)"
  sleep 1.5
  agent_says "$agent" "Arrived while scrolled up ($mode)"
  sleep 2
  shot "$tag-arrival-away-$mode"
  state="$(arrival_state "Arrived while scrolled up ($mode)")"
  arrival_verdict "jump-arrival-away-counted-$mode" "$state" "below counted" "absent counted"
  at="$(run_tool center "$(app_pid)" "$count_label")"
  read -r cx cy <<< "$at"
  if [ "$cy" -eq "$cy" ] 2>/dev/null; then
    note "click the counted button: $(run_tool clicks "$cx" "$cy" 1)"
    sleep 1.5
    shot "$tag-arrival-away-clicked-$mode"
    arrival_verdict "jump-arrival-away-click-$mode" "$(arrival_state "Arrived while scrolled up ($mode)")" "bottom none"
  else
    verdict "jump-arrival-away-click-$mode" "FAIL (no counted button: $at)"
  fi

  note "$(run_tool wheel "$sx" "$sy" 3000)"
  sleep 1.5
  agent_says "$agent" "Arrived again while scrolled up ($mode)"
  sleep 2
  note "$(run_tool wheel "$sx" "$sy" -6000)"
  sleep 1.5
  shot "$tag-arrival-wheeled-down-$mode"
  arrival_verdict "jump-arrival-wheeled-down-$mode" "$(arrival_state "Arrived again while scrolled up ($mode)")" "bottom none"

  for _ in 1 2 3 4 5 6 7 8; do
    run_tool wheel "$sx" "$sy" 5000 > /dev/null
    sleep 0.3
  done
  sleep 1.5
  agent_says "$agent" "Arrived far up ($mode)"
  sleep 2
  shot "$tag-arrival-far-up-$mode"
  state="$(arrival_state "Arrived far up ($mode)")"
  arrival_verdict "jump-arrival-far-counted-$mode" "$state" "below counted" "absent counted"
  at="$(run_tool center "$(app_pid)" "$count_label")"
  read -r cx cy <<< "$at"
  if [ "$cy" -eq "$cy" ] 2>/dev/null; then
    note "click the counted button far up: $(run_tool clicks "$cx" "$cy" 1)"
    sleep 1.5
    shot "$tag-arrival-far-clicked-$mode"
    arrival_verdict "jump-arrival-far-click-$mode" "$(arrival_state "Arrived far up ($mode)")" "bottom none"
  else
    verdict "jump-arrival-far-click-$mode" "FAIL (no counted button far up: $at)"
  fi
  quit_app
}

chat_misses=""
chat_shots=0
chat_blind=0
film_way=video

chat_region() { sed -nE 's/.* view (-?[0-9]+) (-?[0-9]+) ([0-9]+) ([0-9]+) .*/\1 \2 \3 \4/p' <<< "$1"; }

chat_seen() {
  local tag="$1" label="$2" want="$3" line place button unread region ink="no picture" state
  line="$(run_tool chat "$(app_pid)")"
  read -r place button _ <<< "$line"
  unread="$(sed -nE 's/.* unread ([a-z-]+) newest .*/\1/p' <<< "$line")"
  region="$(chat_region "$line")"
  rm -f "$out/chat-look.png"
  if [ -n "$region" ] && screencapture -x -t png -R "${region// /,}" "$out/chat-look.png" 2>/dev/null; then
    ink="$(run_tool ink "$out/chat-look.png")"
    if [[ "$ink" =~ ^[0-9.]+\ [0-9.]+$ ]]; then
      awk -v ink="$ink" 'BEGIN { split(ink, part, " "); exit part[1] < 0.004 || part[2] > 0.33 ? 0 : 1 }' && place="empty"
    else
      ink="not checkable: $ink"
      chat_blind=$((chat_blind + 1))
    fi
  else
    chat_blind=$((chat_blind + 1))
  fi
  state="$place $button"
  [ "$want" = unread ] && state="$unread"
  note "$tag $label: $line, ink $ink"
  if [ "$place" != empty ]; then
    case "$want" in
      newest) [ "$state" = "bottom none" ] && return 0 ;;
      unread) [ "$state" = in-view ] && return 0 ;;
      drawn) [ "$place" != unknown ] && return 0 ;;
    esac
  else
    state="empty $button"
  fi
  chat_misses+=" $label (${state/ /, button })"
  chat_shots=$((chat_shots + 1))
  if [ "$chat_shots" -le 24 ]; then
    shot "$tag-${label// /-}"
    [ -s "$out/chat-look.png" ] && cp "$out/chat-look.png" "$out/$tag-${label// /-}-look.png"
  fi
  return 1
}

chat_verdict() {
  if [ -n "$chat_misses" ]; then
    verdict "$1" "FAIL (of $2:$chat_misses)"
  elif [ "$chat_blind" -gt 0 ]; then
    verdict "$1" "FAIL (not checkable: $chat_blind of $2 without a picture)"
  else
    verdict "$1" "pass ($2)"
  fi
  chat_misses=""
  chat_blind=0
}

chat_send() {
  run_tool click "$(app_pid)" "=Message" > /dev/null
  sleep 0.2
  run_tool type "$1" > /dev/null
  run_tool key return > /dev/null
}

long_text() {
  local n line text="**Отчёт $1.** Разобрал всё по порядку."
  for n in $(seq 1 "$2"); do
    line="Пункт $n: проверил выгрузку, сверил ноябрь и записал, что осталось сделать до пятницы, чтобы ничего не потерять."
    text+=$'\n\n'"$line"
  done
  echo "$text"
}

stays() {
  local mode="$1" tag="$2" w="$3" h="$4" round agent n checks=0 long="${agents[1]:-}" full="${agents[3]:-}" reading now line
  [ "${#agents[@]}" -ge 5 ] || return 0
  look "$mode"
  run_tool pointer move 10 "$((h + 80))" > /dev/null
  start "$mode-$tag" "$w" "$h" || return 1

  for round in 1 2 3; do
    for agent in "${agents[@]:0:5}"; do
      open_chat "$agent" chat 1.2
      checks=$((checks + 1))
      chat_seen "$tag" "open $round $agent" newest
    done
  done
  chat_verdict "jump-chats-open-at-newest-$mode" "$checks chats opened"

  checks=0
  for round in 1 2; do
    for agent in "${agents[@]:0:5}"; do
      agent_says "$agent" "$(long_text "$round для $agent" $((round * 9)))"
      agent_says "$agent" "Коротко о $round"
      sleep 0.4
      open_chat "$agent" chat 1.2
      checks=$((checks + 1))
      chat_seen "$tag" "unread $round $agent" unread
    done
  done
  chat_verdict "jump-chats-open-at-unread-$mode" "$checks chats opened"

  checks=0
  for agent in "$long" "$full"; do
    agent_says "$agent" "$(long_text "непрочитанное для $agent" 24)"
    for n in 1 2 3; do agent_says "$agent" "Непрочитанное $n для $agent"; done
    open_chat "$agent" chat 1.5
    line="$(run_tool chat "$(app_pid)")"
    [[ "$line" == away* ]] || chat_misses+=" $agent (not checkable: the unread messages fit the chat: ${line%% covered*})"
    reading="$(run_tool rows "$(app_pid)" | grep -v ' Unread messages$' | head -1)"
    agent_says "$agent" "$(long_text "пока он читает $agent" 12)"
    sleep 2
    now="$(run_tool rows "$(app_pid)" | grep -F -- "${reading#* * }" | head -1)"
    note "$tag arrival at the unread line in $agent: read ${reading:-none}, now ${now:-out of view}"
    chat_seen "$tag" "line $agent" drawn
    checks=$((checks + 1))
    if [ -z "$reading" ] || [ -z "$now" ] || [ $((${reading%% *} - ${now%% *})) -gt 3 ] || [ $((${now%% *} - ${reading%% *})) -gt 3 ]; then
      chat_misses+=" $agent (read at ${reading%% *}, now ${now%% *})"
      shot "$tag-line-moved-$agent"
    fi
  done
  chat_verdict "jump-arrival-at-the-unread-line-$mode" "$checks chats"

  checks=0
  for round in 1 2 3 4; do
    for agent in "${agents[@]:0:5}"; do
      open_chat "$agent" chat 0.9
      chat_seen "$tag" "switched $round $agent" newest
      chat_send "Send $round after a switch"
      sleep 0.7
      chat_seen "$tag" "sent $round $agent" newest
      sleep 1.4
      chat_seen "$tag" "answered $round $agent" newest
      checks=$((checks + 3))
    done
  done
  chat_verdict "jump-switch-and-send-$mode" "$checks looks"

  checks=0
  for round in 1 2 3 4 5; do
    for agent in "$long" "${agents[2]}"; do
      open_chat "$agent" chat 1
      chat_send "Send $round before a switch"
      sleep 0.4
      if [ "$agent" = "$long" ]; then open_chat "${agents[2]}" chat 1.2; else open_chat "$long" chat 1.2; fi
      agent_says "$agent" "$(long_text "$round, пока открыт другой чат" $((round * 4)))"
      sleep 0.6
      open_chat "$agent" chat 1
      chat_seen "$tag" "kept $round $agent" unread
      checks=$((checks + 1))
    done
  done
  chat_verdict "jump-answers-in-a-kept-chat-$mode" "$checks looks"

  checks=0
  open_chat "$long" chat 1.2
  for n in $(seq 1 24); do
    chat_send "Send $n in a row"
    sleep 0.7
    chat_seen "$tag" "row sent $n" newest
    sleep 1.2
    chat_seen "$tag" "row answered $n" newest
    checks=$((checks + 2))
  done
  chat_verdict "jump-sends-in-a-row-$mode" "$checks looks"

  checks=0
  open_chat "$full" chat 1.2
  for n in $(seq 1 430); do
    if [ $((n % 17)) -eq 0 ]; then
      agent_says "$full" "$(long_text "$n" 14)"
    else
      agent_says "$full" "Сообщение $n из длинного дня"
    fi
  done
  sleep 3
  chat_seen "$tag" "full arrived" newest
  for n in $(seq 1 8); do
    chat_send "Send $n in a full chat"
    sleep 0.7
    chat_seen "$tag" "full sent $n" newest
    sleep 1.2
    chat_seen "$tag" "full answered $n" newest
    checks=$((checks + 2))
  done
  chat_verdict "jump-sends-in-a-full-chat-$mode" "$((checks + 1)) looks"

  checks=0
  for n in 1 2 3; do
    for agent in "$long" "${agents[2]}" "${agents[0]}" "${agents[4]}"; do open_chat "$agent" chat 0.8; done
    open_chat "$full" chat 1.2
    chat_seen "$tag" "full opened $n" newest
    checks=$((checks + 1))
  done
  chat_verdict "jump-full-chat-opens-at-newest-$mode" "$checks looks"
  quit_app
}

film_start() {
  local file="$1" seconds="$2" region="$3" until n=0
  rm -rf "$file" "$file.stills"
  if [ "$film_way" = stills ]; then
    mkdir -p "$file.stills"
    until=$(($(date +%s) + seconds))
    while [ "$(date +%s)" -lt "$until" ]; do
      n=$((n + 1))
      screencapture -x -t png -R "${region// /,}" "$file.stills/$(printf %04d "$n").png" 2>/dev/null
    done &
    filming=$!
    return 0
  fi
  limit $((seconds + 15)) screencapture -v -V "$seconds" -x "$file" > "$file.log" 2>&1 &
  filming=$!
  sleep 1.2
}

stills_seen() {
  local folder="$1" still ink worst=0 at="" n=0
  for still in "$folder"/*.png; do
    ink="$(run_tool ink "$still")"
    [[ "$ink" =~ ^[0-9.]+\ [0-9.]+$ ]] || continue
    n=$((n + 1))
    if awk -v gap="${ink#* }" -v worst="$worst" 'BEGIN { exit gap > worst ? 0 : 1 }'; then
      worst="${ink#* }"
      at="$still"
    fi
  done
  [ "$n" -gt 0 ] || return 1
  cp "$at" "$2" 2>/dev/null
  echo "$n stills, tallest empty band $worst in $(basename "${at:-none}"), over a third for $(awk -v worst="$worst" 'BEGIN { print worst > 0.33 ? "1.00" : "0.00" }') s"
}

film_seen() {
  local tag="$1" label="$2" file="$3" region="$4" result over emptiest="$out/$1-${2// /-}-emptiest.png"
  wait "$filming"
  if [ "$film_way" = stills ]; then
    result="$(stills_seen "$file.stills" "$emptiest")"
  else
    result="$(run_tool film "$file" $region "$emptiest")"
  fi
  note "$tag $label film: $result"
  over="$(sed -nE 's/.* over a third for ([0-9.]+) s$/\1/p' <<< "$result")"
  if [ -z "$over" ]; then
    chat_blind=$((chat_blind + 1))
    [ -f "$file" ] && note "the recording is $(wc -c < "$file") bytes: $(tail -1 "$file.log" 2>/dev/null)"
    film_way=stills
  elif awk -v over="$over" 'BEGIN { exit over > 0.04 ? 0 : 1 }'; then
    chat_misses+=" $label (${result#*, })"
    films=$((films + 1))
    [ "$films" -le 6 ] && [ -f "$file" ] && cp "$file" "$out/$tag-${label// /-}.mov"
  else
    rm -f "$emptiest"
  fi
  rm -rf "$file" "$file.log" "$file.stills"
}

send_scene() {
  local mode="$1" tag="$2" w="$3" h="$4" rounds="$5" round agent other line region checks=0 text film="${RUNNER_TEMP:-/tmp}/chat-send.mov" n films=0
  [ "${#agents[@]}" -ge 5 ] || return 0
  look "$mode"
  run_tool pointer move 10 "$((h + 80))" > /dev/null
  start "$mode-$tag" "$w" "$h" || return 1
  curl -s --max-time 5 -X POST "$server/api/dev/auto-reply-delay" -H 'content-type: application/json' -d '{"ms": 250}' > /dev/null
  other="${agents[4]}"
  for round in $(seq 1 "$rounds"); do
    for agent in "${agents[1]}" "${agents[3]}"; do
      text="Send $round in the $mode scene"
      if [ $((round % 2)) -eq 0 ]; then
        text+=$'\n'"$(for n in 2 3 4 5 6 7 8 9; do echo "Line $n of a long message that fills the field before it is sent"; done)"
      fi
      open_chat "$agent" chat 1
      printf '%s' "$text" | pbcopy
      run_tool click "$(app_pid)" "=Message" > /dev/null
      sleep 0.2
      run_tool key v command > /dev/null
      sleep 0.6
      line="$(run_tool chat "$(app_pid)")"
      region="$(chat_region "$line")"
      if [ $((round % 3)) -eq 0 ]; then
        open_chat "$other" chat 1
        film_start "$film" 5 "${region:-0 0 0 0}"
        open_chat "$agent" chat 0.35
      else
        film_start "$film" 4 "${region:-0 0 0 0}"
      fi
      (sleep 0.12; agent_says "$agent" "$(long_text "$round во время отправки" $((round % 4 * 5)))") &
      note "$tag scene $round $agent: $(run_tool press "$(app_pid)" "=Send")"
      film_seen "$tag" "scene $round $agent" "$film" "${region:-0 0 0 0}"
      chat_seen "$tag" "scene end $round $agent" newest
      checks=$((checks + 1))
    done
  done
  chat_verdict "jump-send-scene-never-empty-$mode" "$checks sends filmed"
  curl -s --max-time 5 -X POST "$server/api/dev/auto-reply-delay" -H 'content-type: application/json' -d '{"ms": 1000}' > /dev/null
  quit_app
}

steady_verdict() {
  local name="$1" file="$2" result
  result="$(awk '
    $1 == "turn" {
      if ($4 == "none") { wrong = wrong " " $2 " (nothing to compare)"; next }
      turns++
      number[turns] = $2; moved[turns] = $4; least[turns] = $5; most[turns] = $6
      times[$4]++
      if (times[$4] > times[want]) want = $4
    }
    END {
      for (n = 1; n <= turns; n++) {
        if (most[n] - least[n] > 3) wrong = wrong " " number[n] " (rows moved " least[n] " to " most[n] ")"
        else if (moved[n] - want > 3 || want - moved[n] > 3) wrong = wrong " " number[n] " (moved " moved[n] ")"
      }
      if (want < 40 && want > -40) wrong = wrong " none scrolled"
      print turns + 0 "|" want + 0 "|" wrong
    }' "$file")"
  local turns want wrong
  IFS='|' read -r turns want wrong <<< "$result"
  if [ "$turns" -lt 10 ]; then
    verdict "$name" "FAIL (not checkable: $turns turns$wrong)"
  elif [ -n "$wrong" ]; then
    verdict "$name" "FAIL (each turn should move $want:$wrong)"
  else
    verdict "$name" "pass ($turns turns of $want)"
  fi
}

steady() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-}" other="${agents[0]:-}" line x y rw rh region way first now
  [ -n "$agent" ] || return 0
  look "$mode"
  run_tool pointer move 10 "$((h + 80))" > /dev/null
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$other" chat 1
  open_chat "$agent" chat 1.5
  line="$(run_tool chat "$(app_pid)")"
  region="$(chat_region "$line")"
  read -r x y rw rh <<< "$region"
  if ! [ "${rh:-x}" -eq "${rh:-x}" ] 2>/dev/null; then
    verdict "jump-steady-scroll-$mode" "FAIL (not checkable: $line)"
    quit_app
    return 0
  fi
  x=$((x + rw / 2))
  y=$((y + rh / 2))
  run_tool wheel "$x" "$y" 300 > /dev/null
  sleep 1
  run_tool steady "$(app_pid)" "$x" "$y" 200 24 > "$out/$tag-steady-up-1.txt"
  run_tool steady "$(app_pid)" "$x" "$y" 200 24 > "$out/$tag-steady-up-2.txt"
  cat "$out/$tag-steady-up-1.txt" "$out/$tag-steady-up-2.txt" > "$out/$tag-steady-up.txt"
  chat_seen "$tag" "after wheeling up" drawn
  run_tool steady "$(app_pid)" "$x" "$y" -200 24 > "$out/$tag-steady-down.txt"
  chat_seen "$tag" "after wheeling down" drawn
  steady_verdict "jump-steady-scroll-up-$mode" "$out/$tag-steady-up.txt"
  steady_verdict "jump-steady-scroll-down-$mode" "$out/$tag-steady-down.txt"

  for way in narrower wider lower page page-off; do
    first="$(run_tool rows "$(app_pid)" whole | head -1)"
    [ -n "$first" ] || first="$(run_tool rows "$(app_pid)" | head -1)"
    case "$way" in
      narrower) run_tool arrange "$(app_pid)" 40 40 $((w - 300)) "$h" > /dev/null ;;
      wider) run_tool arrange "$(app_pid)" 40 40 "$w" "$h" > /dev/null ;;
      lower) run_tool arrange "$(app_pid)" 40 40 "$w" $((h - 220)) > /dev/null ;;
      page*) run_tool key i command > /dev/null ;;
    esac
    sleep 1.2
    now="$(run_tool rows "$(app_pid)")"
    note "$tag $way: first row ${first:-none}, now $(head -1 <<< "$now")"
    chat_seen "$tag" "$way while reading further up" drawn
    if [ -z "$first" ]; then
      chat_misses+=" $way (no row before)"
    elif ! grep -qF -- "${first#* * }" <<< "$now"; then
      chat_misses+=" $way (lost ${first#* * })"
      shot "$tag-$way-lost"
    fi
  done
  run_tool arrange "$(app_pid)" 40 40 "$w" "$h" > /dev/null
  sleep 1
  chat_verdict "jump-resize-keeps-the-place-$mode" "5 changes of the size"

  for way in opens closes; do
    limit 20 screencapture -v -V 3 -x "$out/$tag-page-$way.mov" > /dev/null 2>&1 &
    filming=$!
    sleep 1.2
    run_tool key i command > /dev/null
    wait "$filming"
  done

  run_tool wheel "$x" "$y" -20000 60 > /dev/null
  sleep 1
  run_tool wheel "$x" "$y" -20000 60 > /dev/null
  sleep 1
  chat_seen "$tag" "at the bottom" newest
  for way in narrower lower wider page page-off; do
    case "$way" in
      narrower) run_tool arrange "$(app_pid)" 40 40 $((w - 300)) "$h" > /dev/null ;;
      lower) run_tool arrange "$(app_pid)" 40 40 $((w - 300)) $((h - 220)) > /dev/null ;;
      wider) run_tool arrange "$(app_pid)" 40 40 "$w" "$h" > /dev/null ;;
      page*) run_tool key i command > /dev/null ;;
    esac
    sleep 1.2
    chat_seen "$tag" "$way at the bottom" newest
  done
  chat_verdict "jump-resize-keeps-the-bottom-$mode" "6 looks"
  quit_app
}

read_elsewhere() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[2]:-}" other="${agents[0]:-}" pid line
  [ -n "$agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 1.5
  open_chat "$other" chat 1.5
  agent_says "$agent" "$(long_text "прочитан на телефоне" 30)"
  agent_says "$agent" "Последнее из прочитанного на телефоне"
  sleep 5
  quit_app
  (cd "$here/../.." && node -e 'const WebSocket = require("ws"); const ws = new WebSocket(process.argv[1]); ws.on("open", () => { ws.send(JSON.stringify({ t: "read", agentId: process.argv[2] })); setTimeout(() => process.exit(0), 800); });' "$socket" "$agent") || note "the read mark was not sent"
  pid="$(pgrep -f server/main.ts | head -1)"
  kill -STOP "$pid"
  launch "$mode-$tag-again"
  sleep 4
  note "arrange: $(run_tool arrange "$(app_pid)" 40 40 "$w" "$h")"
  open_chat "$agent" chat 2
  shot "$tag-read-elsewhere-offline-$mode"
  kill -CONT "$pid"
  wait_connected || note "no client after the server went on"
  sleep 4
  line="$(run_tool chat "$(app_pid)")"
  shot "$tag-read-elsewhere-$mode"
  note "read elsewhere: $line"
  if [[ "$line" == "bottom none "* && "$line" == *" unread none "* ]]; then
    verdict "jump-no-old-unread-line-$mode" pass
  else
    verdict "jump-no-old-unread-line-$mode" "FAIL ($line)"
  fi
  quit_app
}

unread_after_switch() {
  local mode="$1" tag="$2" agent="$3" wx="$4" wy="$5" ww="$6" wh="$7" other="${agents[0]:-}" n line attach ly ay
  if [ -z "$other" ] || [ "$other" = "$agent" ]; then
    verdict "jump-unread-line-after-switch-$mode" "FAIL (not checkable: no other chat)"
    return 0
  fi
  for _ in 1 2 3 4 5 6 7 8; do
    run_tool wheel "$((wx + ww * 2 / 3))" "$((wy + wh / 2))" 5000 > /dev/null
    sleep 0.3
  done
  sleep 1.5
  open_chat "$other" chat 3
  for n in 1 2; do
    agent_says "$agent" "Unread after switching $n"
    sleep 0.5
  done
  sleep 2
  open_chat "$agent" chat 3
  shot "$tag-jump-unread-after-switch-$mode"
  line="$(run_tool frame "$(app_pid)" "Unread messages")"
  attach="$(run_tool frame "$(app_pid)" "=Attach")"
  note "unread line after switching back ($mode): $line, composer $attach"
  read -r _ ly _ <<< "$line"
  read -r _ ay _ <<< "$attach"
  if [ "$ly" -eq "$ly" ] 2>/dev/null && [ "$ay" -eq "$ay" ] 2>/dev/null && [ "$ly" -ge "$wy" ] && [ "$ly" -lt "$ay" ]; then
    verdict "jump-unread-line-after-switch-$mode" pass
  else
    verdict "jump-unread-line-after-switch-$mode" "FAIL (unread line $line, composer $attach)"
  fi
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
        y = box[2] + 0
        if (best == "" || (pick == "min" && w < bw) || (pick == "max" && w > bw) || (pick == "low" && y > by)) { best = box[1] " " box[2] " " box[3] " " box[4]; bw = w; by = y }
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
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[1]:-}" info wx wy ww wh row rx rw at x y width height x0 y0 bx edge cx cw ox focused copied original quoted typed mine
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
    verdict "double-click-text-no-reply-$mode" "FAIL (not checkable: no window $info)"
    quit_app
    return 0
  fi
  read -r cx _ cw _ <<< "$(run_tool frame "$(app_pid)" "=Message" AXTextArea)"
  bring "Собрал Mac-версию"
  sleep 1
  shot "$tag-reply-chat-$mode"
  row="$(labelled "Собрал Mac-версию" max)"
  at="$(labelled "Собрал Mac-версию" min)"
  note "report row: $row, text: $at"
  read -r rx _ rw _ <<< "$row"
  read -r x y width height <<< "$at"
  if ! [ "$width" -eq "$width" ] 2>/dev/null || ! [ "$rw" -eq "$rw" ] 2>/dev/null; then
    verdict "double-click-text-no-reply-$mode" "FAIL (not checkable: no report text, $at)"
    quit_app
    return 0
  fi
  x0=$((x + 40))
  y0=$((y + 14))
  edge=$((rx + rw))
  if [ "${cw:-x}" -eq "${cw:-x}" ] 2>/dev/null && [ $((cx + cw)) -lt "$edge" ]; then edge=$((cx + cw)); fi
  if [ "$edge" -lt $((rx + rw)) ]; then bx=$((edge - 20)); else bx=$((rx + rw * 4 / 5)); fi
  note "$(run_tool clicks "$x0" "$y0" 1)"
  sleep 1.2
  if reply_shown; then verdict "single-click-no-reply-$mode" FAIL; note "$(run_tool key escape)"; sleep 0.6; else verdict "single-click-no-reply-$mode" pass; fi
  printf '' | pbcopy
  note "$(run_tool clicks "$x0" "$y0" 2)"
  sleep 1.2
  shot "$tag-reply-text-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-reply-text.txt"
  if reply_shown; then
    verdict "double-click-text-no-reply-$mode" FAIL
    press "=Cancel reply" || true
    sleep 0.8
  else
    verdict "double-click-text-no-reply-$mode" pass
  fi
  note "$(run_tool key c command)"
  sleep 0.6
  copied="$(pbpaste)"
  if [ -n "$copied" ] && [[ "$copied" != *[[:space:]]* ]]; then verdict "double-click-text-selects-word-$mode" pass; else verdict "double-click-text-selects-word-$mode" "FAIL (copied [$(printf '%s' "$copied" | head -c 200 | tr '\n' '|')])"; fi
  note "beside the bubble: $bx,$y0 (row $rx..$((rx + rw)), text $x..$((x + width)), chat up to $edge, window $wx..$((wx + ww)))"
  note "$(run_tool clicks "$bx" "$y0" 2)"
  sleep 1.2
  shot "$tag-reply-beside-$mode"
  if reply_shown; then verdict "double-click-beside-replies-$mode" pass; else verdict "double-click-beside-replies-$mode" FAIL; fi
  focused="$(run_tool focused "$(app_pid)")"
  note "focused after the double click: $focused"
  if [[ "$focused" == AXText*Message* ]]; then verdict "reply-focuses-composer-$mode" pass; else verdict "reply-focuses-composer-$mode" "FAIL ($focused)"; fi
  note "$(run_tool key escape)"
  sleep 0.8
  if reply_shown; then
    verdict "escape-drops-reply-$mode" FAIL
    press "=Cancel reply" || true
    sleep 0.8
  else
    verdict "escape-drops-reply-$mode" pass
  fi
  note "$(run_tool clicks "$bx" "$y0" 2)"
  sleep 1.2
  reply_shown || note "no reply bar after the second double click beside the bubble"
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
  if [ "$quoted" = "$original" ]; then at="$(labelled "Quote from" low)"; else at="$(labelled "$typed" max)"; fi
  note "own message row: $at"
  read -r x y width height <<< "$at"
  if [ "$width" -eq "$width" ] 2>/dev/null; then
    ox=$((x + 24))
    note "$(run_tool clicks "$ox" "$((y + height - 16))" 2)"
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
  if ! show_page; then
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
    bring "Собрал Mac-версию"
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
  if show_page; then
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
  if other_answer_click chat "$mode" "$tag" && press "Tasks, "; then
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
  hover_row "Tasks, " "$tag-hover-inbox-$mode" || true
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

composer_look() {
  local name="$1" rect x y w h
  rect="$(run_tool frame "$(app_pid)" "=Message")"
  read -r x y w h _ <<< "$rect"
  if [ "${w:-x}" -eq "${w:-x}" ] 2>/dev/null; then
    screencapture -x -R "$x,$y,$w,$h" "$out/$name.png" || true
    look_ocr="$(run_tool ocr "$out/$name.png" | grep -v IOServiceMatching | tr '\n' ' ')"
  else
    look_ocr="ocr failed: no composer ($rect)"
  fi
  look_caret="$(run_tool caret "$(app_pid)")"
  note "composer $name: ocr: $look_ocr; caret: $look_caret"
}

in_view() {
  local which="$1" re fy fh y h
  re="frame (-?[0-9]+) (-?[0-9]+) ([0-9]+) ([0-9]+)"
  [[ "$look_caret" =~ $re ]] || return 2
  fy="${BASH_REMATCH[2]}"
  fh="${BASH_REMATCH[4]}"
  re="$which (-?[0-9]+) (-?[0-9]+) ([0-9]+) ([0-9]+)"
  [[ "$look_caret" =~ $re ]] || return 2
  y="${BASH_REMATCH[2]}"
  h="${BASH_REMATCH[4]}"
  [ "$y" -ge $((fy - 2)) ] && [ $((y + h)) -le $((fy + fh + 2)) ]
}

composer_expect() {
  local check="$1" want="$2" unwanted="${3:-}" end start read="ocr failed"
  if [ -n "$look_ocr" ] && [[ "$look_ocr" != "ocr failed"* ]]; then
    read="reads $want"
    [[ "$look_ocr" == *"$want"* ]] || read="does not read $want"
    [ -n "$unwanted" ] && [[ "$look_ocr" == *"$unwanted"* ]] && read+=", reads $unwanted"
  fi
  in_view last
  end=$?
  in_view first
  start=$?
  if [ "$end" -eq 2 ]; then
    if [[ "$read" == "reads $want" ]]; then
      verdict "$check" "pass (ocr: $look_ocr)"
    else
      verdict "$check" "FAIL (accessibility gives no character bounds and ocr $read: $look_ocr; $look_caret)"
    fi
  elif [ "$end" -ne 0 ]; then
    verdict "$check" "FAIL (the last character is not in view: $look_caret; ocr $read: $look_ocr)"
  elif [ -n "$unwanted" ] && [ "$start" -eq 0 ]; then
    verdict "$check" "FAIL (the first character is still in view: $look_caret; ocr $read: $look_ocr)"
  else
    verdict "$check" "pass (the last character is in view: $look_caret; ocr $read)"
  fi
}

composer_clear() {
  run_tool key a command > /dev/null
  run_tool key delete > /dev/null
  sleep 0.8
}

composer_scroll() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[4]:-${agents[0]:-}}" round lines n long
  [ -n "$agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  note "composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
  sleep 0.5
  for round in 1 2 3 4 5 6; do
    run_tool type "Round $round of typing: the quick brown fox jumps over the lazy dog while the message grows line by line MARK$round " > /dev/null
    sleep 1
    composer_look "$tag-composer-crop-typed-$round-$mode"
    composer_expect "composer-typing-shows-end-$round-$mode" "MARK$round"
  done
  shot "$tag-composer-typed-$mode"
  composer_clear
  lines="ALPHASTART first pasted line"
  for n in $(seq 2 39); do lines+=$'\n'"Pasted line $n of a long text"; done
  lines+=$'\n'"OMEGAEND last pasted line"
  printf '%s' "$lines" | pbcopy
  run_tool key v command > /dev/null
  sleep 1.5
  composer_look "$tag-composer-crop-pasted-$mode"
  composer_expect "composer-paste-shows-end-$mode" OMEGAEND ALPHASTART
  shot "$tag-composer-pasted-$mode"
  lines="SECONDSTART pasted again"
  for n in $(seq 2 19); do lines+=$'\n'"Second paste line $n"; done
  lines+=$'\n'"SECONDEND last line"
  printf '%s' "$lines" | pbcopy
  run_tool key v command > /dev/null
  sleep 1.5
  composer_look "$tag-composer-crop-pasted-again-$mode"
  composer_expect "composer-second-paste-shows-end-$mode" SECONDEND SECONDSTART
  run_tool type " TYPEDAFTER" > /dev/null
  sleep 1
  composer_look "$tag-composer-crop-typed-after-paste-$mode"
  composer_expect "composer-typing-after-paste-shows-end-$mode" TYPEDAFTER
  composer_clear
  long="PHRASESTART"
  for n in $(seq 1 70); do long+=" dictated word $n"; done
  long+=" PHRASEEND"
  note "phrase insert: $(run_tool insert "$long")"
  sleep 1.5
  composer_look "$tag-composer-crop-inserted-$mode"
  composer_expect "composer-insert-shows-end-$mode" PHRASEEND PHRASESTART
  if seen "=Send"; then verdict "composer-insert-enables-send-$mode" pass; else verdict "composer-insert-enables-send-$mode" "FAIL (no Send button after the insert)"; fi
  shot "$tag-composer-inserted-$mode"
  composer_clear
  long="AXSTART"
  for n in $(seq 1 70); do long+=" dictated word $n"; done
  long+=" AXEND"
  note "accessibility insert: $(run_tool axinsert "$(app_pid)" "$long")"
  sleep 1.5
  composer_look "$tag-composer-crop-ax-inserted-$mode"
  if [[ "$look_caret" =~ length\ ([0-9]+) ]] && [ "${BASH_REMATCH[1]}" -gt 0 ]; then
    verdict "ax-insert-keeps-text-$mode" "pass (${BASH_REMATCH[1]} characters)"
    if seen "=Send"; then verdict "ax-insert-enables-send-$mode" pass; else verdict "ax-insert-enables-send-$mode" "FAIL (no Send button)"; fi
  else
    verdict "ax-insert-keeps-text-$mode" "FAIL (the composer is empty: $look_caret)"
  fi
  shot "$tag-composer-ax-inserted-$mode"
  composer_clear
  shot "$tag-composer-cleared-$mode"
  quit_app
}

draft_length() {
  [[ "$look_caret" =~ length\ ([0-9]+) ]] && echo "${BASH_REMATCH[1]}" || echo "?"
}

draft_read() {
  local name="$1"
  note "composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
  sleep 0.8
  composer_look "$name"
}

draft_texts() { db "SELECT count(*) FROM messages WHERE role = 'andrei' AND json_extract(body_json, '\$.text') = ?" "$1"; }

draft_kill() {
  note "kill -9: $(app_pid)"
  pkill -9 -x "$process" || true
  wait_gone 40 || note "the app is still running after kill -9"
  sleep 1
}

drafts() {
  local mode="$1" tag="$2" w="$3" h="$4" offline="${5:-}" agent="${agents[4]:-${agents[0]:-}}" other="${agents[1]:-}" typed len port server_pid queued before after
  [ -n "$agent" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" -crewDraftsReset YES || return 1
  open_chat "$agent" chat 3
  typed="DRAFTKEPT typed before the kill $mode"
  note "composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
  sleep 0.5
  run_tool type "$typed" > /dev/null
  sleep 1
  composer_look "$tag-draft-typed-$mode"
  if [ -n "$other" ]; then
    open_chat "$other" chat 2
    open_chat "$agent" chat 2
    draft_read "$tag-draft-switched-$mode"
    len="$(draft_length)"
    if [[ "$look_ocr" == *DRAFTKEPT* ]] || [ "$len" = "${#typed}" ]; then verdict "draft-kept-switching-chats-$mode" "pass (ocr: $look_ocr; length $len of ${#typed})"; else verdict "draft-kept-switching-chats-$mode" "FAIL (ocr: $look_ocr; $look_caret)"; fi
  fi
  sleep 1.5
  draft_kill
  start "$mode-$tag-killed" "$w" "$h" -crewDraftsReset NO || return 1
  open_chat "$agent" chat 3
  draft_read "$tag-draft-after-kill-$mode"
  shot "$tag-draft-after-kill-$mode"
  len="$(draft_length)"
  if [[ "$look_ocr" == *DRAFTKEPT* ]] || [ "$len" = "${#typed}" ]; then verdict "draft-kept-after-kill-$mode" "pass (ocr: $look_ocr; length $len of ${#typed})"; else verdict "draft-kept-after-kill-$mode" "FAIL (ocr: $look_ocr; length $len of ${#typed}; $look_caret)"; fi
  composer_clear
  sleep 1.5
  draft_kill
  start "$mode-$tag-cleared" "$w" "$h" -crewDraftsReset NO || return 1
  open_chat "$agent" chat 3
  draft_read "$tag-draft-cleared-$mode"
  len="$(draft_length)"
  if [[ "$look_ocr" != *DRAFTKEPT* ]] && [ "$len" = 0 ]; then verdict "draft-cleared-after-kill-$mode" "pass (ocr: $look_ocr; length $len)"; else verdict "draft-cleared-after-kill-$mode" "FAIL (the cleared draft came back: ocr $look_ocr; length $len)"; fi
  if [ -z "$offline" ]; then
    quit_app
    return 0
  fi
  port="$(echo "$socket" | sed -E 's#^wss?://[^/:]+:([0-9]+).*#\1#')"
  server_pid="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -1)"
  if [ -z "$server_pid" ]; then
    verdict "draft-unsent-message-sent-after-kill-$mode" "FAIL (not checkable: no server listening on $port)"
    quit_app
    return 0
  fi
  queued="Queued while the server was stopped $mode"
  note "server $server_pid stopped: $(kill -STOP "$server_pid" 2>&1)"
  sleep 75
  shot "$tag-draft-server-stopped-$mode"
  note "composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
  run_tool type "$queued" > /dev/null
  sleep 0.5
  run_tool key return > /dev/null
  sleep 2
  shot "$tag-draft-queued-$mode"
  draft_kill
  note "server $server_pid continued: $(kill -CONT "$server_pid" 2>&1)"
  sleep 4
  before="$(draft_texts "$queued")"
  start "$mode-$tag-resent" "$w" "$h" -crewDraftsReset NO || return 1
  open_chat "$agent" chat 3
  for _ in $(seq 1 20); do
    after="$(draft_texts "$queued")"
    [ "$after" = 0 ] || break
    sleep 0.5
  done
  sleep 5
  after="$(draft_texts "$queued")"
  shot "$tag-draft-resent-$mode"
  if [ "$before" = 0 ] && [ "$after" = 1 ]; then
    verdict "draft-unsent-message-sent-after-kill-$mode" "pass (on the server before the relaunch: $before, after: $after)"
  else
    verdict "draft-unsent-message-sent-after-kill-$mode" "FAIL (on the server before the relaunch: $before, after: $after; 0 then 1 expected)"
  fi
  quit_app
}

behind_todos() { db "SELECT count(*) FROM todos WHERE title = ?" "$1"; }

behind_field() {
  local clicked x y above
  clicked="$(run_tool click "$(app_pid)" "=New task" AXText)"
  note "new task: $clicked"
  [[ "$clicked" == clicked* ]] && return 0
  read -r _ above _ <<< "$(run_tool frame "$(app_pid)" "Send the Atlas invoice")"
  read -r x y _ <<< "$(run_tool frame "$(app_pid)" "Renew the passport")"
  [[ "$above" =~ ^[0-9]+$ && "$x" =~ ^[0-9]+$ && "$y" =~ ^[0-9]+$ ]] || return 1
  note "new task by its place: $(run_tool clicks "$((x + 30))" "$((y + y - above + 10))" 1)"
}

behind() {
  local mode="$1" tag="$2" w="$3" h="$4" slow=4899 hold="$out/behind.hold" log="$out/$2-proxy-$1.log" port proxy title sockets
  port="$(echo "$socket" | sed -E 's#^wss?://[^/:]+:([0-9]+).*#\1#')"
  title="Typed while behind $mode"
  rm -f "$hold"
  node "$here/held-proxy.mjs" "$slow" "$port" "$hold" > "$log" 2>&1 &
  proxy=$!
  look "$mode"
  start "$mode-$tag" "$w" "$h" -crew.serverURL "ws://127.0.0.1:$slow/ws" || { kill "$proxy"; return 1; }
  sleep 5
  shot "$tag-before-$mode"
  quit_app
  touch "$hold"
  start "$mode-$tag-held" "$w" "$h" -crew.serverURL "ws://127.0.0.1:$slow/ws" || { kill "$proxy"; return 1; }
  press "Tasks, " || true
  sleep 2
  if has_label "Updating…"; then verdict "behind-says-updating-$mode" pass; else verdict "behind-says-updating-$mode" "FAIL (no Updating… in the window)"; fi
  if behind_field; then
    sleep 0.8
    run_tool type "$title" > /dev/null
    sleep 0.5
    run_tool key return > /dev/null
  fi
  sleep 1.5
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-waiting-$mode.txt"
  shot "$tag-todo-waiting-$mode"
  if has_label "$title" && has_label "Sending"; then verdict "behind-todo-waits-in-sight-$mode" "pass (on the server: $(behind_todos "$title"))"; else verdict "behind-todo-waits-in-sight-$mode" "FAIL (the task or its clock is not in the window; on the server: $(behind_todos "$title"))"; fi
  sleep 65
  sockets="$(grep -c "opened while held" "$log")"
  shot "$tag-todo-waiting-over-a-minute-$mode"
  if [ "$sockets" = 1 ] && has_label "Updating…"; then verdict "behind-waits-for-a-slow-load-$mode" pass; else verdict "behind-waits-for-a-slow-load-$mode" "FAIL (sockets opened: $sockets, 1 expected; or Updating… is gone)"; fi
  if has_label "$title" && has_label "Sending"; then verdict "behind-todo-still-waits-after-a-minute-$mode" pass; else verdict "behind-todo-still-waits-after-a-minute-$mode" "FAIL (the task or its clock is gone)"; fi
  rm -f "$hold"
  for _ in $(seq 1 20); do
    has_label "Mark as done: $title" && break
    sleep 0.5
  done
  sleep 1
  shot "$tag-todo-arrived-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-arrived-$mode.txt"
  if has_label "Mark as done: $title" && ! has_label "Updating…" && [ "$(behind_todos "$title")" = 1 ]; then verdict "behind-todo-lands-once-$mode" pass; else verdict "behind-todo-lands-once-$mode" "FAIL (the task is not on the list, or still Updating…; on the server: $(behind_todos "$title"), 1 expected)"; fi
  note "proxy: $(grep -E "^(opened|closed)" "$log" | tr '\n' ';')"
  quit_app
  kill "$proxy"
}

search_label() { run_tool tree "$(app_pid)" | grep -oE "[0-9]+ of [0-9]+|No matches|This server can’t search yet|No connection" | head -1; }

search_wait() {
  local want="$1" label=""
  for _ in $(seq 1 24); do
    label="$(search_label)"
    [ "$label" = "$want" ] && break
    sleep 0.25
  done
  echo "${label:-nothing}"
}

search_paint() {
  local region
  region="$(chat_region "$(run_tool chat "$(app_pid)")")"
  [ -n "$region" ] || { echo "0 no chat"; return; }
  screencapture -x -t png -R "${region// /,}" "$out/search-look.png" 2>/dev/null
  run_tool paint "$out/search-look.png" "$1"
}

search_same() {
  local name="$1" before="$2" after="$3" result
  result="$(awk -F'\t' '
    { split($0, part, " "); top = part[1]; label = $0; sub(/^-?[0-9]+ -?[0-9]+ /, "", label) }
    NR == FNR { if (label in first) twice[label] = 1; first[label] = top; next }
    label in first && !(label in twice) { seen++; if (top - first[label] > 2 || first[label] - top > 2) moved = moved " " label " by " (top - first[label]) ";" }
    END { print seen + 0 "|" moved }' <(echo "$before") <(echo "$after"))"
  if [ "${result%%|*}" -lt 1 ]; then
    verdict "$name" "FAIL (no row of before is in view)"
  elif [ -n "${result#*|}" ]; then
    verdict "$name" "FAIL (moved:${result#*|})"
  else
    verdict "$name" "pass (${result%%|*} rows where they were)"
  fi
}

search_to_the_end() {
  local file="$1"
  [[ "$(run_tool chat "$(app_pid)")" == "bottom none"* ]] || return 0
  awk '
    $1 == "turn" { turns++; line[turns] = $0; moved[turns] = $4 }
    END {
      last = turns
      while (last > 1 && moved[last] == 0) last--
      if (last < turns || moved[last] != moved[1]) last--
      for (n = 1; n <= last; n++) print line[n]
    }' "$file" > "$file.part"
  mv "$file.part" "$file"
}

search_at() {
  local tag="$1" want="$2" text="$3" label paint
  label="$(search_wait "$want")"
  sleep 0.9
  paint="$(search_paint "$search_color")"
  shot "$tag"
  if [ "$label" != "$want" ]; then
    verdict "search-$tag" "FAIL (the bar says $label, $want expected)"
  elif [ "${paint%% *}" -lt 60 ] 2>/dev/null; then
    verdict "search-$tag" "FAIL (no full mark in view: $paint)"
  elif [ -n "$text" ] && ! run_tool rows "$(app_pid)" | grep -qF -- "$text"; then
    verdict "search-$tag" "FAIL ($text is not in view)"
  else
    verdict "search-$tag" "pass ($label, mark $paint)"
  fi
}

search_texts() {
  local name missing=""
  for name in "Spelling and Grammar" Substitutions Transformations Speech; do
    grep -q "^$name | enabled" <<< "$1" || missing+=" $name;"
  done
  [ -z "$missing" ] && echo pass || echo "FAIL (not in Edit:$missing)"
}

search_right_click() {
  local way="$1" what="$2" x y w h name offered="" missing=""
  read -r x y w h _ <<< "$(run_tool frame "$(app_pid)" "=Message")"
  if ! [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null; then
    note "right click $way, $what: not checkable, no message field"
    return 0
  fi
  run_tool pointer move "$((x + 50))" "$((y + h / 2))" > /dev/null
  sleep 0.3
  run_tool pointer rightdown "$((x + 50))" "$((y + h / 2))" > /dev/null
  sleep 0.1
  run_tool pointer rightup "$((x + 50))" "$((y + h / 2))" > /dev/null
  sleep 1.5
  shot "right-click-$way-$what"
  run_tool tree "$(app_pid)" | grep AXMenu > "$out/right-click-$way-$what.txt"
  for name in "Spelling and Grammar" Substitutions Transformations Speech; do
    if grep -q "$name" "$out/right-click-$way-$what.txt"; then offered+=" $name;"; else missing+=" $name;"; fi
  done
  note "right click $way, $what: $(grep -c AXMenuItem "$out/right-click-$way-$what.txt") items, offers:${offered:- none of the four}, not there:${missing:- none}"
  run_tool key escape > /dev/null
  sleep 0.8
}

search_menu() {
  local way="$1" agent query found name menu label line
  agent="$(jq -r '.search.agentId // empty' "$seed")"
  query="$(jq -r '.search.query // empty' "$seed")"
  found="$(jq -r '.search.found // empty' "$seed")"
  [ -n "$agent" ] || return 0
  start "menu-$way" "$width" "$height" -crewDraftsReset YES -crewFindMenu "$way" || return 1
  open_chat "$agent" chat 3
  note "composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
  sleep 1
  for name in Edit Format; do
    echo "== $name, the cursor in $(run_tool focused "$(app_pid)")"
    run_tool menu "$(app_pid)" "$name"
  done > "$out/menus-$way.txt"
  verdict "search-menu-texts-$way" "$(search_texts "$(cat "$out/menus-$way.txt")")"
  run_tool key f command > /dev/null
  sleep 1
  run_tool type "$query" > /dev/null
  label="$(search_wait "1 of $found")"
  sleep 0.5
  run_tool key g command > /dev/null
  label+=", ⌘G $(search_wait "2 of $found")"
  sleep 0.5
  run_tool key g command+shift > /dev/null
  label+=", ⇧⌘G $(search_wait "1 of $found")"
  if [ "$label" = "1 of $found, ⌘G 2 of $found, ⇧⌘G 1 of $found" ]; then verdict "search-menu-keys-$way" "pass ($label)"; else verdict "search-menu-keys-$way" "FAIL ($label)"; fi
  { echo "== Edit while searching"; run_tool menu "$(app_pid)" Edit; } >> "$out/menus-$way.txt"
  run_tool key escape > /dev/null
  sleep 0.8
  run_tool key escape > /dev/null
  sleep 0.8
  line="$(run_tool focused "$(app_pid)")"
  menu="$(run_tool menu "$(app_pid)" Edit)"
  { echo "== Edit, the cursor in $line"; echo "$menu"; } >> "$out/menus-$way.txt"
  verdict "search-menu-texts-without-a-cursor-$way" "$(search_texts "$menu")"
  run_tool key f command > /dev/null
  sleep 1
  if seen "=Search this chat"; then verdict "search-menu-keys-without-a-cursor-$way" "pass (from $line)"; else verdict "search-menu-keys-without-a-cursor-$way" "FAIL (from $line)"; fi
  run_tool key f command+shift > /dev/null
  sleep 0.8
  line="$(run_tool focused "$(app_pid)")"
  if [[ "$line" == AXTextField* && "$line" != *"this chat"* ]]; then verdict "search-menu-sidebar-$way" "pass ($line)"; else verdict "search-menu-sidebar-$way" "FAIL (the cursor is in $line)"; fi
  note "composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
  sleep 0.5
  run_tool type "Draft befor the search" > /dev/null
  sleep 0.8
  search_right_click "$way" word
  run_tool key a command > /dev/null
  sleep 0.5
  search_right_click "$way" selection
  composer_clear
  quit_app
}

search() {
  local mode="$1" tag="$2" w="$3" h="$4" agent query found line x y rw rh before after label n news="новости" seen_late="" port proxy hold="$out/search.hold" slow=4898
  agent="$(jq -r '.search.agentId // empty' "$seed")"
  query="$(jq -r '.search.query // empty' "$seed")"
  found="$(jq -r '.search.found // empty' "$seed")"
  if [ -z "$agent" ]; then
    verdict "search-$tag-$mode" "FAIL (not checkable: the seed has no old chat)"
    return 0
  fi
  [ "$mode" = light ] && news="$query"
  search_color=B4E12E
  [ "$mode" = dark ] && search_color=C9F24E
  look "$mode"
  run_tool pointer move 10 "$((h + 80))" > /dev/null
  start "$mode-$tag" "$w" "$h" -crewDraftsReset YES || return 1
  open_chat "$agent" chat 3
  note "composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
  sleep 0.5
  run_tool type "Draft before the search" > /dev/null
  sleep 1
  for n in Edit Format File View; do
    echo "== $n"
    run_tool menu "$(app_pid)" "$n"
  done > "$out/$tag-menus-$mode.txt"
  if grep -qF "Find in Chat… | enabled | F 0" "$out/$tag-menus-$mode.txt" && grep -qF "Search Chats… | enabled | F 1" "$out/$tag-menus-$mode.txt" && ! grep -qF "Find… |" "$out/$tag-menus-$mode.txt"; then
    verdict "search-in-the-menu-$mode" pass
  else
    verdict "search-in-the-menu-$mode" "FAIL (Edit: $(sed -n '/== Edit/,/== Format/p' "$out/$tag-menus-$mode.txt" | grep -i "find\|search" | tr '\n' ';'))"
  fi
  before="$(run_tool rows "$(app_pid)" long)"
  run_tool key f command > /dev/null
  sleep 1.2
  after="$(run_tool rows "$(app_pid)" long)"
  shot "$tag-search-open-$mode"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-search-$mode.txt"
  line="$(run_tool focused "$(app_pid)")"
  if [[ "$line" == *"Search this chat"* ]]; then verdict "search-opens-$mode" "pass ($line)"; else verdict "search-opens-$mode" "FAIL (the cursor is in $line)"; fi
  if ! seen "=Search this chat"; then
    note "the search did not open, its other checks are left out"
    quit_app
    return 0
  fi
  search_same "search-opens-in-place-$mode" "$before" "$after"

  run_tool type "$query" > /dev/null
  search_at "$tag-1-link-$mode" "1 of $found" "Выложил макет"
  run_tool key return > /dev/null
  search_at "$tag-2-loaded-$mode" "2 of $found" "Пеликан почти готов"
  run_tool key g command > /dev/null
  search_at "$tag-3-loaded-$mode" "3 of $found" "Что там с пеликаном"
  run_tool key return > /dev/null
  search_at "$tag-4-call-$mode" "4 of $found" "Двести тысяч за всё"
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-search-call-$mode.txt"
  run_tool key return > /dev/null
  search_at "$tag-5-voice-$mode" "5 of $found" ""

  before="$(run_tool rows "$(app_pid)" long)"
  for n in 1 2 3; do agent_says "$agent" "$(long_text "пришло во время поиска, $news $n" 3)"; done
  sleep 2
  after="$(run_tool rows "$(app_pid)" long)"
  label="$(search_label)"
  search_same "search-arrivals-move-nothing-$mode" "$before" "$after"
  if [ "$label" = "5 of $found" ]; then verdict "search-arrivals-keep-the-count-$mode" pass; else verdict "search-arrivals-keep-the-count-$mode" "FAIL (the bar says $label)"; fi

  run_tool key return > /dev/null
  search_at "$tag-6-report-end-$mode" "6 of $found" ""
  for n in 1 2 3 4; do
    run_tool key return > /dev/null
    sleep 1.4
    label="$(search_label)"
    [ "$label" = "6 of $found" ] || break
    shot "$tag-6-report-$n-$mode"
    note "return $n inside the report: $label, mark $(search_paint "$search_color")"
  done
  if [ "$n" -gt 1 ] && [ "$label" = "7 of $found" ]; then verdict "search-walks-a-tall-message-$mode" "pass ($n presses)"; else verdict "search-walks-a-tall-message-$mode" "FAIL (after $n presses the bar says $label)"; fi
  search_at "$tag-7-question-$mode" "7 of $found" ""
  run_tool key return > /dev/null
  search_at "$tag-8-first-$mode" "8 of $found" "Заведи проект"
  run_tool key return > /dev/null
  search_at "$tag-9-round-$mode" "1 of $found" "Выложил макет"
  run_tool key return shift > /dev/null
  search_at "$tag-10-back-$mode" "8 of $found" "Заведи проект"
  for n in 7 6; do
    run_tool key g command+shift > /dev/null
    label="$(search_wait "$n of $found")"
  done
  [ "$label" = "6 of $found" ] || note "⇧⌘G: the bar says $label"
  sleep 1

  line="$(run_tool chat "$(app_pid)")"
  read -r x y rw rh <<< "$(chat_region "$line")"
  if [ "${rh:-x}" -eq "${rh:-x}" ] 2>/dev/null; then
    x=$((x + rw / 2))
    y=$((y + rh / 2))
    run_tool steady "$(app_pid)" "$x" "$y" -300 40 > "$out/$tag-search-down-$mode.txt"
    run_tool steady "$(app_pid)" "$x" "$y" -300 40 >> "$out/$tag-search-down-$mode.txt"
    search_to_the_end "$out/$tag-search-down-$mode.txt"
    steady_verdict "search-pages-load-in-place-$mode" "$out/$tag-search-down-$mode.txt"
    shot "$tag-scrolled-down-$mode"
    run_tool steady "$(app_pid)" "$x" "$y" 300 24 > "$out/$tag-search-up-$mode.txt"
    steady_verdict "search-scrolls-back-in-place-$mode" "$out/$tag-search-up-$mode.txt"
  else
    verdict "search-pages-load-in-place-$mode" "FAIL (not checkable: $line)"
  fi

  before="$(run_tool rows "$(app_pid)" long)"
  run_tool key escape > /dev/null
  sleep 1.2
  after="$(run_tool rows "$(app_pid)" long)"
  shot "$tag-closed-$mode"
  search_same "search-closes-in-place-$mode" "$before" "$after"
  line="$(run_tool focused "$(app_pid)")"
  run_tool type " and after it" > /dev/null
  sleep 1
  composer_look "$tag-draft-after-search-$mode"
  if seen "=Search this chat"; then
    verdict "search-escape-$mode" "FAIL (the search is still open)"
  elif [[ "$line" == *Message* && "$look_caret" == *"length 36 "* ]]; then
    verdict "search-escape-$mode" "pass (focus $line, draft $look_ocr)"
  else
    verdict "search-escape-$mode" "FAIL (focus $line, draft $look_ocr)"
  fi
  composer_clear
  press "$jump_label" || press "3 new messages, scroll down" || true
  sleep 2
  shot "$tag-down-$mode"
  run_tool key escape > /dev/null
  sleep 0.5
  { echo "== Edit with the cursor in $(run_tool focused "$(app_pid)")"; run_tool menu "$(app_pid)" Edit; } >> "$out/$tag-menus-$mode.txt"
  line="$(run_tool chat "$(app_pid)")"
  if [[ "$line" == "bottom none"* ]]; then verdict "search-down-to-the-newest-$mode" pass; else verdict "search-down-to-the-newest-$mode" "FAIL ($line)"; fi

  run_tool key f command > /dev/null
  sleep 0.8
  run_tool type "ЕЩЕ ОДИН ТЕКСТ" > /dev/null
  search_at "$tag-yo-$mode" "1 of 1" "Пеликан почти готов"
  run_tool type " zzz" > /dev/null
  label="$(search_wait "No matches")"
  shot "$tag-none-$mode"
  if [ "$label" = "No matches" ]; then verdict "search-no-matches-$mode" pass; else verdict "search-no-matches-$mode" "FAIL (the bar says $label)"; fi
  run_tool key f command+shift > /dev/null
  sleep 0.8
  line="$(run_tool focused "$(app_pid)")"
  shot "$tag-sidebar-$mode"
  if [[ "$line" == AXTextField* && "$line" != *"this chat"* ]]; then verdict "search-sidebar-$mode" "pass ($line)"; else verdict "search-sidebar-$mode" "FAIL (the cursor is in $line)"; fi
  quit_app

  port="$(echo "$socket" | sed -E 's#^wss?://[^/:]+:([0-9]+).*#\1#')"
  rm -f "$hold"
  node "$here/held-proxy.mjs" "$slow" "$port" "$hold" /api/chat/ > "$out/$tag-proxy-$mode.log" 2>&1 &
  proxy=$!
  start "$mode-$tag-old" "$w" "$h" -crew.serverURL "ws://127.0.0.1:$slow/ws" || { kill "$proxy"; return 1; }
  open_chat "$agent" chat 3
  run_tool key f command > /dev/null
  sleep 0.8
  run_tool type "$query" > /dev/null
  label="$(search_wait "This server can’t search yet")"
  sleep 0.5
  shot "$tag-old-server-$mode"
  if [ "$label" = "This server can’t search yet" ]; then verdict "search-old-server-$mode" pass; else verdict "search-old-server-$mode" "FAIL (the bar says $label)"; fi
  run_tool key a command > /dev/null
  touch "$hold"
  run_tool type "$query" > /dev/null
  sleep 1
  shot "$tag-slow-$mode"
  run_tool type " zzz" > /dev/null
  for _ in $(seq 1 24); do
    label="$(search_label)"
    [[ "$label" == *" of "* ]] && seen_late="$label"
    [ "$label" = "No matches" ] && break
    sleep 0.25
  done
  if [ "$label" = "No matches" ] && [ -z "$seen_late" ]; then verdict "search-drops-a-late-answer-$mode" pass; else verdict "search-drops-a-late-answer-$mode" "FAIL (the bar says $label, in between ${seen_late:-nothing})"; fi
  rm -f "$hold"
  quit_app
  kill "$proxy"
}

page_default() {
  local mode="$1" tag="$2" w="$3" h="$4" first="${agents[0]:-}" second="${agents[1]:-}"
  [ -n "$first" ] && [ -n "$second" ] || return 0
  look "$mode"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$first" chat 3
  shot "$tag-page-at-launch-$mode"
  if seen "=Hide the agent page"; then verdict "page-open-at-launch-$mode" pass; else verdict "page-open-at-launch-$mode" "FAIL (no Hide the agent page button)"; fi
  press "Hide the agent page" || true
  sleep 1.5
  open_chat "$second" chat 3
  shot "$tag-page-closed-other-chat-$mode"
  if seen "=Show the agent page"; then verdict "page-stays-closed-in-other-chat-$mode" pass; else verdict "page-stays-closed-in-other-chat-$mode" "FAIL (no Show the agent page button)"; fi
  quit_app
  start "$mode-$tag-again" "$w" "$h" || return 1
  open_chat "$second" chat 3
  shot "$tag-page-after-relaunch-$mode"
  if seen "=Hide the agent page"; then verdict "page-open-after-relaunch-$mode" pass; else verdict "page-open-after-relaunch-$mode" "FAIL (no Hide the agent page button)"; fi
  quit_app
}

secret_asker() {
  curl -s --max-time 5 -X POST "$server/api/dev/subagent" -H 'content-type: application/json' -d "$(jq -cn --arg agent "$1" --arg title "$2" '{agentId: $agent, title: $title, brief: "Sign in to the subscription on the server", activity: "Waiting for the sign-in code"}')" | jq -r '.threadId // empty'
}

secret_card() {
  local body
  body="$(jq -cn --arg agent "$1" --arg thread "$3" --arg label "$2" '{agentId: $agent, threadId: $thread, label: $label, reason: "Open https://claude.ai/login?mode=code&next=%2Fsettings in the browser, sign in to the subscription, then paste the code it shows here. The sign-in page asks again after 10 minutes, so paste it soon.", url: "https://claude.ai/login?mode=code", placeholder: "Code from the sign-in page", delivery: "file"}')"
  curl -s --max-time 5 -X POST "$server/api/dev/secret" -H 'content-type: application/json' -d "$body" | jq -r '.requestId // empty'
}

secret_alive() {
  local tag="$1" what="$2"
  if [ -n "$(app_pid)" ]; then return 0; fi
  note "$what: the app quit"
  crash_report "$tag"
  return 1
}

hit_nil() {
  local mode="$1" tag="$2" since log
  quit_app
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  touch "$out/.before-hit-nil-$tag"
  launch "$mode-$tag-hit-nil" --args -crewHitNilAfter 4 || return 1
  wait_connected || note "no client connected (hit-nil $tag)"
  sleep 8
  if [ -z "$(app_pid)" ]; then
    verdict "secret-hit-nil-$mode" "FAIL (the app quit when its hosting views were hit-tested without a context)"
    crash_report "hit-nil-$tag"
    return 0
  fi
  log="$(app_log "$since")"
  echo "$log" > "$out/app-log-hit-nil-$tag.txt"
  if ! grep -q "hit-guard: on: [1-9]" <<< "$log"; then
    verdict "secret-hit-nil-$mode" "FAIL (no hit-guard line in the app log)"
  elif ! grep -q "hit-hook: alive after [1-9]" <<< "$log"; then
    verdict "secret-hit-nil-$mode" "FAIL (no hit-hook line that the app survived)"
  elif ! grep -q "hit-nil: UIKit asked " <<< "$log"; then
    verdict "secret-hit-nil-$mode" "FAIL (no hit-nil line)"
  else
    verdict "secret-hit-nil-$mode" pass
  fi
  if grep -q "hit-nested: " <<< "$log"; then
    note "hit-nil $tag: nested hit tests logged: $(grep -c "hit-nested: " <<< "$log")"
  fi
  quit_app
}

secrets() {
  local mode="$1" tag="$2" w="$3" h="$4" rounds="${SECRET_ROUNDS:-6}" agent="${agents[2]:-${agents[0]:-}}" i label id at x y crashed=0 rounds_run=0 saved=0 frame fx fy fw fh asker jiggling since_secrets
  [ -n "$agent" ] || return 0
  hit_nil "$mode" "$tag"
  asker="$(secret_asker "$agent" "Connect the subscription $tag $mode")"
  [ -n "$asker" ] || { verdict "secret-save-no-crash-$mode" "FAIL (no sub-agent to ask for the secrets)"; return 1; }
  look "$mode"
  since_secrets="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  start "$mode-$tag" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  for i in $(seq 1 "$rounds"); do
    rounds_run=$((rounds_run + 1))
    label="Login code $tag $i"
    touch "$out/.before-secret-$tag-$i"
    id="$(secret_card "$agent" "$label" "$asker")"
    [ -n "$id" ] || { note "secret $i: no card ($label)"; continue; }
    sleep 2.5
    if [ $((i % 2)) -eq 1 ]; then
      note "secret $i field: $(run_tool click "$(app_pid)" "$label" AXTextField)"
      sleep 0.4
      run_tool type "code-$i-$RANDOM" > /dev/null
      sleep 0.3
      at="$(run_tool center "$(app_pid)" "Save securely")"
      read -r x y <<< "$at"
      if [ -n "${y:-}" ] && [ "$x" -eq "$x" ] 2>/dev/null; then
        run_tool clicks "$x" "$y" 1 > /dev/null
        note "secret $i save: $(run_tool jiggle "$x" "$y" 90 70 2500)"
      else
        note "secret $i: no Save securely button ($at)"
      fi
    else
      frame="$(run_tool frame "$(app_pid)" "Save securely")"
      read -r fx fy fw fh _ <<< "$frame"
      if [ -n "${fh:-}" ] && [ "$fx" -eq "$fx" ] 2>/dev/null; then
        run_tool jiggle "$((fx + fw / 2))" "$((fy + fh / 2))" 120 90 3000 > /dev/null &
        jiggling=$!
        sleep 0.5
        curl -s --max-time 5 -X POST "$server/api/dev/end-prompt" -H 'content-type: application/json' -d "$(jq -cn --arg id "$id" '{itemId: $id, status: "saved"}')" > /dev/null
        wait "$jiggling"
        note "secret $i: closed by the server under the moving pointer"
      else
        note "secret $i: no Save securely button ($frame)"
      fi
    fi
    sleep 1
    if [ "$(db "SELECT json_extract(body_json, '\$.status') FROM messages WHERE kind = 'secret' AND json_extract(body_json, '\$.requestId') = ?" "$id")" = saved ]; then
      saved=$((saved + 1))
    else
      note "secret $i: the card is not saved"
    fi
    if ! secret_alive "secret-$tag-$i" "secret $i"; then
      crashed=$((crashed + 1))
      start "$mode-$tag-again-$i" "$w" "$h" || break
      open_chat "$agent" chat 3
      continue
    fi
    note "secret $i message: $(run_tool click "$(app_pid)" "Message")"
    run_tool type "Sent under the pointer $i" > /dev/null
    frame="$(run_tool frame "$(app_pid)" "Message")"
    read -r fx fy fw fh _ <<< "$frame"
    run_tool key return > /dev/null
    if [ -n "${fh:-}" ] && [ "$fx" -eq "$fx" ] 2>/dev/null; then
      run_tool jiggle "$((fx + fw / 2))" "$((fy - 160))" 200 120 2500 > /dev/null
    fi
    sleep 0.5
    if ! secret_alive "secret-send-$tag-$i" "send $i"; then
      crashed=$((crashed + 1))
      start "$mode-$tag-again-send-$i" "$w" "$h" || break
      open_chat "$agent" chat 3
    fi
    [ "$i" -eq 1 ] && shot "$tag-secret-saved-$mode"
  done
  quit_app
  if grep -q "hit-nested: \|hit-nil: " <<< "$(app_log "$since_secrets")"; then
    note "secrets $mode: hit test lines in the app log: $(app_log "$since_secrets" | grep -c "hit-nested: \|hit-nil: ")"
  fi
  if [ "$crashed" -gt 0 ]; then
    verdict "secret-save-no-crash-$mode" "FAIL (the app quit $crashed times in $rounds_run rounds)"
  elif [ "$saved" -lt "$rounds_run" ]; then
    verdict "secret-save-no-crash-$mode" "FAIL (only $saved of $rounds_run cards were saved)"
  else
    verdict "secret-save-no-crash-$mode" "pass ($rounds_run cards saved)"
  fi
}

picture_open() {
  local round="$1" above below ax ay aw ah bx by x y
  if seen "~/crew-snapshot/screen.png"; then
    reveal_link "~/crew-snapshot/screen.png" || return 1
  else
    reveal_link "~/crew-snapshot/server.log" peek
    above="$(run_tool frame "$(app_pid)" "~/crew-snapshot/build-report.pdf")"
    below="$(run_tool frame "$(app_pid)" "~/crew-snapshot/server.log")"
    read -r ax ay aw ah _ <<< "$above"
    read -r bx by _ <<< "$below"
    if ! [ "${ah:-x}" -eq "${ah:-x}" ] 2>/dev/null || ! [ "${by:-x}" -eq "${by:-x}" ] 2>/dev/null; then
      note "picture $round: the link's neighbours are not found ($above / $below)"
      return 1
    fi
    x=$((bx + 30))
    y=$(((ay + ah + by) / 2))
    run_tool pointer move "$x" "$y" > /dev/null
    sleep 0.15
    note "picture $round: the link's text view is awake, clicked between its neighbours: $(run_tool clicks "$x" "$y" 1)"
  fi
  for _ in $(seq 1 16); do
    if seen "=Close the file"; then
      sleep 1.2
      return 0
    fi
    sleep 0.25
  done
  note "picture $round: the pane did not open"
  return 1
}

picture_close() {
  local round="$1" at x y step jiggling dx dy
  at="$(run_tool center "$(app_pid)" "=Close the file")"
  read -r x y <<< "$at"
  if ! [ -n "${y:-}" ] || ! [ "$x" -eq "$x" ] 2>/dev/null; then
    note "picture $round: no Close the file button ($at)"
    return 1
  fi
  for step in 10 9 8 7 6 5 4 3 2 1 0; do
    run_tool pointer move "$((x - step * 30))" "$((y + step * 40))" > /dev/null
    sleep 0.02
  done
  case $((round % 4)) in
    0) dx=2; dy=2 ;;
    1) dx=40; dy=30 ;;
    2) dx=180; dy=140 ;;
    *) dx=6; dy=4 ;;
  esac
  if [ $((round % 4)) -eq 3 ]; then
    run_tool jiggle "$x" "$y" "$dx" "$dy" 2500 > /dev/null &
    jiggling=$!
    sleep 0.3
    run_tool clicks "$x" "$y" 1 > /dev/null
    wait "$jiggling"
  else
    run_tool clicks "$x" "$y" 1 > /dev/null
    run_tool jiggle "$x" "$y" "$dx" "$dy" 2500 > /dev/null
  fi
  return 0
}

picture() {
  local mode="$1" tag="$2" w="$3" h="$4" guarded="$5" rounds="${PICTURE_ROUNDS:-$6}" agent="${agents[1]:-}" i crashed=0 opened=0 closed=0 away=0 open_after=0 front since log args=() name
  [ -n "$agent" ] || return 0
  name="$mode"
  args=(-crewHitProbe YES)
  [ "$guarded" = guarded ] || { args=(-crewHitGuard NO); name="unguarded-$mode"; }
  defaults write com.apple.CrashReporter DialogType none
  look "$mode"
  quit_app
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  start "$name-$tag-picture" "$w" "$h" ${args[@]+"${args[@]}"} || return 1
  open_chat "$agent" chat 3
  [ "$w" -ge 1200 ] && show_page
  for i in $(seq 1 "$rounds"); do
    touch "$out/.before-picture-$name-$tag-$i"
    picture_open "$i" || continue
    opened=$((opened + 1))
    [ "$i" -eq 1 ] && shot "$tag-picture-open-$name"
    picture_close "$i" || continue
    sleep 0.5
    if [ -z "$(app_pid)" ]; then
      crashed=$((crashed + 1))
      note "picture $i ($name): the app quit when the picture was closed"
      crash_report "picture-$name-$tag-$i"
      start "$name-$tag-picture-again-$i" "$w" "$h" ${args[@]+"${args[@]}"} || break
      open_chat "$agent" chat 3
      continue
    fi
    closed=$((closed + 1))
    if ! front="$(run_tool front "$process")"; then
      away=$((away + 1))
      note "picture $i ($name): Crew is not in front after the close: $front"
      shot "$tag-picture-away-$name-$i"
    fi
    if seen "=Close the file"; then
      open_after=$((open_after + 1))
      note "picture $i ($name): the pane is still open after the click on Close the file"
    fi
    [ "$i" -eq 1 ] && shot "$tag-picture-closed-$name"
  done
  quit_app
  log="$(app_log "$since" 1000)"
  echo "$log" > "$out/app-log-picture-$name-$tag.txt"
  note "picture $name: $opened of $rounds rounds opened the picture, $crashed crashes, hit-nil lines $(grep -c " · hit-nil: " <<< "$log"), hit-nested lines $(grep -c " · hit-nested: " <<< "$log"), hit-change lines $(grep -c " · hit-change: " <<< "$log"), hit-hover-update lines $(grep -c " · hit-hover-update: " <<< "$log"), crash reports in the app log $(grep -c " · previous-run: crashed" <<< "$log")"
  note "picture $name probe: $(grep " · hit-probe: " <<< "$log" | tail -1 | sed 's/.* · hit-probe: //')"
  if [ "$guarded" != guarded ]; then
    note "picture-close-unguarded-$mode: the app quit $crashed times in $opened closes without the hit test guard"
    return 0
  fi
  if [ "$opened" -eq 0 ]; then
    verdict "picture-close-no-crash-$mode" "FAIL (the picture never opened in the side pane)"
  elif [ "$crashed" -gt 0 ]; then
    verdict "picture-close-no-crash-$mode" "FAIL (the app quit $crashed times in $opened closes)"
  else
    verdict "picture-close-no-crash-$mode" "pass ($closed closes)"
  fi
  if [ "$away" -gt 0 ]; then
    verdict "picture-close-stays-front-$mode" "FAIL (Crew was not in front after $away of $closed closes)"
  elif [ "$closed" -gt 0 ]; then
    verdict "picture-close-stays-front-$mode" "pass"
  fi
  if [ "$open_after" -gt 0 ]; then
    verdict "picture-close-closes-pane-$mode" "FAIL (the pane stayed open after $open_after of $closed clicks)"
  elif [ "$closed" -gt 0 ]; then
    verdict "picture-close-closes-pane-$mode" "pass"
  fi
}

window_center() {
  local info
  info="$(run_tool window "$process" | head -1)"
  if [[ "$info" =~ ^[0-9]+\ (-?[0-9]+),(-?[0-9]+)\ ([0-9]+)x([0-9]+) ]]; then
    echo "$((BASH_REMATCH[1] + BASH_REMATCH[3] / 2)) $((BASH_REMATCH[2] + BASH_REMATCH[4] / 2))"
  fi
}

ips_has() {
  local tag="$1" pattern="$2"
  [ -f "$out/crash-$tag.ips" ] && grep -q "$pattern" "$out/crash-$tag.ips"
}

hit_update() {
  local mode="$1" tag="$2" kind="$3" guard="$4" name since log at x y crashed=no args
  name="hit-update-$kind-$guard-$mode"
  args=(-crewHitUpdate "$kind" -crewHitUpdateAfter 10)
  [ "$guard" = unguarded ] && args+=(-crewHitGuard NO)
  defaults write com.apple.CrashReporter DialogType none
  look "$mode"
  quit_app
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  touch "$out/.before-$name"
  start "$name-$tag" 1280 860 "${args[@]}" || return 1
  at="$(window_center)"
  read -r x y <<< "$at"
  if [ -n "${y:-}" ]; then
    note "$name: $(run_tool jiggle "$x" "$y" 30 20 20000)"
  else
    note "$name: no window to move the pointer over ($at)"
    sleep 20
  fi
  sleep 2
  if [ -z "$(app_pid)" ]; then
    crashed=yes
    for _ in 1 2 3 4; do
      crash_report "$name"
      [ -f "$out/crash-$name.ips" ] && break
      sleep 4
    done
  fi
  shot "$tag-$name"
  quit_app
  log="$(app_log "$since" 1000)"
  echo "$log" > "$out/app-log-$name.txt"
  note "$name: crashed $crashed, hook lines: $(grep " · hit-update-hook: " <<< "$log" | sed 's/.* · hit-update-hook: //' | tr '\n' ';')"
  note "$name: hit-update lines $(grep -c " · hit-update: " <<< "$log"), hit-deferred lines $(grep -c " · hit-deferred: " <<< "$log"), hit-nil lines $(grep -c " · hit-nil: " <<< "$log"), hit-nested lines $(grep -c " · hit-nested: " <<< "$log")"
  if [ "$guard" = unguarded ]; then
    if [ "$crashed" = no ]; then
      verdict "repro-$name" "FAIL (the app did not crash without the guard)"
    elif ips_has "$name" "precondition_failure"; then
      verdict "repro-$name" "pass (crashed in AttributeGraph's precondition_failure, as on Andrei's Mac)"
    else
      verdict "repro-$name" "pass (crashed; no AttributeGraph precondition in the crash report)"
    fi
    return 0
  fi
  if [ "$crashed" = yes ]; then
    verdict "$name" "FAIL (the app quit)"
    return 0
  fi
  if ! grep -q "hit-update-hook: round [0-9]* $kind: alive after it" <<< "$log"; then
    verdict "$name" "FAIL (the hook never ran inside an update)"
  elif ! grep -q "hit-update-hook: round [0-9]* $kind: in sizeThatFits, it sees a SwiftUI update: yes" <<< "$log"; then
    verdict "$name" "FAIL (inside sizeThatFits the guard does not see a SwiftUI update)"
  elif ! grep -q "hit-update-hook: armed: .* outside an update it sees one: no" <<< "$log"; then
    verdict "$name" "FAIL (outside an update the guard sees one: it would answer every hit test with none)"
  elif ! grep -q " · hit-update: " <<< "$log"; then
    verdict "$name" "FAIL (no hit-update line)"
  else
    verdict "$name" pass
  fi
  if ! grep -q "hit-guard: on: [1-9].* · SwiftUI update check on · " <<< "$log"; then
    verdict "hit-guard-update-check-$kind-$guard-$mode" "FAIL (the hit-guard line does not say the update check is on)"
  fi
}

hit_send() {
  local mode="$1" tag="$2" guard="$3" rounds="${4:-6}" a="${agents[4]:-${agents[0]:-}}" name since log args=() i n lines at x y jiggling crashed=0 sent=0
  [ -n "$a" ] || return 0
  name="hit-send-$guard-$mode"
  [ "$guard" = unguarded ] && args=(-crewHitGuard NO)
  defaults write com.apple.CrashReporter DialogType none
  look "$mode"
  quit_app
  since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  for i in $(seq 1 "$rounds"); do
    if [ -z "$(app_pid)" ]; then
      start "$name-$tag-$i" 1280 860 ${args[@]+"${args[@]}"} || break
      open_chat "$a" chat 3
    fi
    note "$name $i composer: $(run_tool click "$(app_pid)" "=Message" AXText)"
    at="$(run_tool center "$(app_pid)" "=Message")"
    lines="SENDSTART $i first line of a long message"
    for n in $(seq 2 40); do lines+=$'\n'"Line $n of long message $i"; done
    printf '%s' "$lines" | pbcopy
    run_tool key v command > /dev/null
    sleep 1.2
    [ "$i" -eq 1 ] && shot "$tag-$name-pasted"
    touch "$out/.before-$name-$i"
    read -r x y <<< "$at"
    if [ -n "${y:-}" ] && [ "$x" -eq "$x" ] 2>/dev/null; then
      run_tool jiggle "$x" "$y" 80 12 3000 > /dev/null &
      jiggling=$!
      sleep 0.6
      run_tool key return > /dev/null
      wait "$jiggling"
    else
      run_tool key return > /dev/null
      sleep 3
    fi
    sleep 1
    if [ -z "$(app_pid)" ]; then
      crashed=$((crashed + 1))
      note "$name $i: the app quit when the long message was sent"
      crash_report "$name-$i"
      continue
    fi
    sent=$((sent + 1))
  done
  quit_app
  log="$(app_log "$since" 1000)"
  echo "$log" > "$out/app-log-$name.txt"
  note "$name: $sent of $rounds long messages sent without a crash, $crashed crashes, hit-update lines $(grep -c " · hit-update: " <<< "$log"), hit-deferred lines $(grep -c " · hit-deferred: " <<< "$log"), hit-nil lines $(grep -c " · hit-nil: " <<< "$log")"
  if [ "$guard" = unguarded ]; then
    note "repro-$name: the app quit $crashed times in $rounds sends of a long message without the guard"
    return 0
  fi
  if [ "$crashed" -gt 0 ]; then
    verdict "$name" "FAIL (the app quit $crashed times in $rounds sends of a long message)"
  elif [ "$sent" -eq 0 ]; then
    verdict "$name" "FAIL (no message was sent)"
  elif ! grep -q " · hit-deferred: UIKit asked for a hover update forcing a hit test during a SwiftUI update" <<< "$log"; then
    verdict "$name" "FAIL (no hover update was deferred: the composer's layout did not ask for one, so the check proves nothing)"
  elif ! grep -q "ComposerField.sizeThatFits" <<< "$log"; then
    verdict "$name" "FAIL (the deferred hover update did not come from the composer's layout)"
  else
    verdict "$name" "pass ($sent sends)"
  fi
}

hits() {
  local mode="$1" tag="$2" bars
  bars="$(defaults read -g AppleShowScrollBars 2>/dev/null || echo unset)"
  defaults write -g AppleShowScrollBars -string WhenScrolling
  note "hits: scroll bars $bars, now WhenScrolling (overlay scroll bars, as with a trackpad)"
  hit_update "$mode" "$tag" direct unguarded
  hit_update "$mode" "$tag" direct guarded
  hit_send "$mode" "$tag" unguarded "${HIT_SEND_ROUNDS:-12}"
  hit_send "$mode" "$tag" guarded "${HIT_SEND_ROUNDS:-6}"
  if [ "$bars" = unset ]; then defaults delete -g AppleShowScrollBars 2>/dev/null || true; else defaults write -g AppleShowScrollBars -string "$bars"; fi
}

gif_at=""

gif_play() {
  local what="$1" region="$2" name="$3" x y w h result color seen=""
  read -r x y w h <<< "$region"
  gif_at=""
  if ! [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null || [ "$w" -le 0 ] || [ "$h" -le 0 ]; then
    verdict "gif-plays-$name" "FAIL ($what: no region to look at, got '$region')"
    return 1
  fi
  for _ in $(seq 1 40); do
    rm -f "$out/gif-sample.png"
    if screencapture -x -t png -R "$x,$y,$w,$h" "$out/gif-sample.png" 2> /dev/null && [ -s "$out/gif-sample.png" ]; then
      result="$(run_tool color "$out/gif-sample.png" "$x" "$y" "$w" "$h")"
      color="${result%% *}"
      [[ "$result" == *" at "* ]] && gif_at="${result##* at }"
      [[ " $seen " == *" $color "* ]] || seen+=" $color"
      [[ " $seen " == *" red "* && " $seen " == *" blue "* ]] && break
    else
      result="screencapture wrote no picture"
    fi
    sleep "0.$((RANDOM % 3 + 1))"
  done
  rm -f "$out/gif-sample.png"
  note "gif $name: in $x,$y ${w}x$h seen:$seen; last: $result"
  if [[ " $seen " == *" red "* && " $seen " == *" blue "* ]]; then
    verdict "gif-plays-$name" pass
  else
    verdict "gif-plays-$name" "FAIL ($what showed only$seen; the GIF has red and blue frames)"
  fi
}

gif_row() {
  run_tool frames "$(app_pid)" "*$1" | awk '$3 > 40 && $4 > 40' | sort -k2 -n | tail -1
}

gif_window() {
  local info wx wy ww wh
  info="$(run_tool window "$process" | head -1)"
  read -r _ wx ww <<< "$info"
  wy="${wx#*,}"
  wx="${wx%,*}"
  wh="${ww#*x}"
  ww="${ww%x*}"
  echo "$wx $wy $ww $wh"
}

gif_tile() {
  local rx ry rw rh
  read -r rx ry rw rh <<< "$(run_tool frames "$(app_pid)" "Pasted image.gif, ready" | awk '$3 > 30 && $3 < 200' | tail -1)"
  if [ "${rh:-x}" -eq "${rh:-x}" ] 2>/dev/null; then
    echo "$rx $ry $rw $rh"
    return 0
  fi
  read -r rx ry rw rh <<< "$(run_tool frames "$(app_pid)" "=Remove Pasted image.gif" | tail -1)"
  [ "${rh:-x}" -eq "${rh:-x}" ] 2>/dev/null || return 1
  echo "$((rx + rw / 2 + 5 - 64)) $((ry + rh / 2 - 5)) 64 64"
}

gif_reveal() {
  local wx wy ww wh x y w h sx by last=""
  for _ in $(seq 1 30); do
    read -r wx wy ww wh <<< "$(gif_window)"
    [ "${wh:-x}" -eq "${wh:-x}" ] 2>/dev/null || return 1
    sx="$(chat_x "$wx" "$ww")"
    by=$((wy + wh / 2))
    read -r x y w h <<< "$(gif_row "Image loop.gif")"
    if [ -n "$y" ] && [ "$y" = "$last" ]; then
      note "gif: the message stays at $x $y ${w}x$h"
      return 0
    fi
    last="$y"
    if ! [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null; then
      run_tool wheel "$sx" "$by" 600 > /dev/null
    elif [ "$y" -lt $((wy + 90)) ]; then
      run_tool wheel "$sx" "$by" "$(( wy + 130 - y > 1200 ? 1200 : wy + 130 - y ))" > /dev/null
    elif [ $((y + h)) -gt $((wy + wh - 100)) ] && [ "$y" -gt $((wy + 130)) ]; then
      run_tool wheel "$sx" "$by" "-$(( y + h - wy - wh + 150 > 1200 ? 1200 : y + h - wy - wh + 150 ))" > /dev/null
    else
      note "gif: the message is in view at $x $y ${w}x$h"
      return 0
    fi
    sleep 0.6
  done
  note "gif: the message did not come into view: ${y:-not found}"
  return 1
}

gif() {
  local mode="$1" tag="$2" w="$3" h="$4" agent="${agents[4]:-}" row window x y pane tile result
  [ -n "$agent" ] || return 0
  look "$mode"
  quit_app
  start "$mode-$tag-gif" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  gif_reveal
  run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-gif-$mode.txt"
  window="$(gif_window)"
  row="$(gif_row "Image loop.gif")"
  if [ -z "$row" ]; then
    shot "$tag-gif-no-bubble-$mode"
    verdict "gif-plays-bubble-$mode" "FAIL (no message with Image loop.gif in the chat; see ui-tree-$tag-gif-$mode.txt)"
    quit_app
    return 1
  fi
  gif_play "the GIF in the chat" "$row" "bubble-$mode"
  shot "$tag-gif-chat-$mode"

  sleep 1
  row="$(gif_row "Image loop.gif")"
  read -r x y w h <<< "$row"
  if [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null && screencapture -x -t png -R "$x,$y,$w,$h" "$out/gif-sample.png" 2> /dev/null; then
    result="$(run_tool color "$out/gif-sample.png" "$x" "$y" "$w" "$h")"
    [[ "$result" == *" at "* ]] && gif_at="${result##* at }"
    rm -f "$out/gif-sample.png"
  fi
  if [ -n "$gif_at" ]; then
    read -r x y <<< "$gif_at"
    note "gif: click on the GIF at $x,$y (row $row): $(run_tool clicks "$x" "$y" 1)"
    for _ in $(seq 1 24); do
      seen "=Close" && break
      sleep 0.25
    done
    if ! seen "=Close"; then
      shot "$tag-gif-click-missed-$mode"
      note "gif: the click did not open the GIF; pressing its message instead: $(run_tool press "$(app_pid)" "*Image loop.gif")"
      for _ in $(seq 1 24); do
        seen "=Close" && break
        sleep 0.25
      done
    fi
    sleep 1
  fi
  if seen "=Close"; then
    gif_play "the GIF opened full screen" "$(gif_window)" "viewer-$mode"
    shot "$tag-gif-viewer-$mode"
    if seen "=Share"; then verdict "gif-viewer-share-$mode" pass; else verdict "gif-viewer-share-$mode" "FAIL (no Share button)"; fi
    press "=Close" || run_tool key escape > /dev/null
    sleep 1.5
  else
    shot "$tag-gif-no-viewer-$mode"
    verdict "gif-plays-viewer-$mode" "FAIL (the GIF did not open full screen after a click at ${gif_at:-nothing})"
  fi

  if reveal_link "~/crew-snapshot/loop.gif"; then
    for _ in $(seq 1 24); do
      seen "=Close the file" && break
      sleep 0.25
    done
    sleep 1.5
    window="$(gif_window)"
    read -r x y w h <<< "$window"
    read -r pane _ <<< "$(run_tool center "$(app_pid)" "Resize the file pane")"
    if [ "${pane:-x}" -eq "${pane:-x}" ] 2>/dev/null && [ "$pane" -gt "$x" ]; then
      gif_play "the GIF in the file pane" "$((pane + 4)) $((y + 60)) $((x + w - pane - 8)) $((h - 70))" "pane-$mode"
    else
      verdict "gif-plays-pane-$mode" "FAIL (the file pane did not open)"
    fi
    shot "$tag-gif-pane-$mode"
    press "=Close the file" > /dev/null || true
    sleep 1
  else
    verdict "gif-plays-pane-$mode" "FAIL (no link to ~/crew-snapshot/loop.gif)"
  fi

  note "copy gif: $(run_tool copygif "$HOME/crew-snapshot/loop.gif")"
  note "composer: $(run_tool click "$(app_pid)" "Message")"
  sleep 0.5
  run_tool key v command > /dev/null
  for _ in $(seq 1 40); do
    seen "Pasted image.gif, ready" && break
    sleep 0.25
  done
  sleep 0.5
  tile="$(gif_tile)"
  if [ -n "$tile" ]; then
    gif_play "the pasted GIF in the composer" "$tile" "paste-tile-$mode"
    shot "$tag-gif-paste-tile-$mode"
    run_tool key return > /dev/null
    sleep 3
    result="$(file_row "Pasted image.gif")"
    note "gif paste: the newest Pasted image.gif row: $result"
    if [[ "$result" == "image/gif "* ]]; then verdict "gif-paste-uploads-gif-$mode" pass; else verdict "gif-paste-uploads-gif-$mode" "FAIL (uploaded as $result)"; fi
    row="$(gif_row "Image Pasted image.gif")"
    if [ -n "$row" ]; then
      gif_play "the sent GIF in the chat" "$row" "paste-sent-$mode"
      shot "$tag-gif-paste-sent-$mode"
    else
      run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-gif-sent-$mode.txt"
      verdict "gif-plays-paste-sent-$mode" "FAIL (no message with Image Pasted image.gif in the chat)"
    fi
  else
    shot "$tag-gif-paste-no-tile-$mode"
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-gif-paste-$mode.txt"
    verdict "gif-plays-paste-tile-$mode" "FAIL (no Pasted image.gif tile in the composer after ⌘V; a pasted GIF used to become Pasted image.png)"
  fi
  quit_app
}

video_row() {
  run_tool frames "$(app_pid)" "*$1" | awk '$3 > 40 && $4 > 40' | sort -k2 -n | tail -1
}

video_reveal() {
  local label="$1" wx wy ww wh x y w h sx by last=""
  for _ in $(seq 1 80); do
    read -r wx wy ww wh <<< "$(gif_window)"
    [ "${wh:-x}" -eq "${wh:-x}" ] 2>/dev/null || return 1
    sx="$(chat_x "$wx" "$ww")"
    by=$((wy + wh / 2))
    read -r x y w h <<< "$(video_row "$label")"
    if [ -n "$y" ] && [ "$y" = "$last" ]; then
      note "video: $label stays at $x $y ${w}x$h"
      return 0
    fi
    last="$y"
    if ! [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null; then
      run_tool wheel "$sx" "$by" "$((wh * 4 / 5))" > /dev/null
    elif [ "$y" -lt $((wy + 90)) ]; then
      run_tool wheel "$sx" "$by" "$(( wy + 130 - y > 1200 ? 1200 : wy + 130 - y ))" > /dev/null
    elif [ $((y + h)) -gt $((wy + wh - 100)) ] && [ "$y" -gt $((wy + 130)) ]; then
      run_tool wheel "$sx" "$by" "-$(( y + h - wy - wh + 150 > 1200 ? 1200 : y + h - wy - wh + 150 ))" > /dev/null
    else
      note "video: $label is in view at $x $y ${w}x$h"
      return 0
    fi
    sleep 0.6
  done
  note "video: $label did not come into view: ${y:-not found}"
  return 1
}

video_tile_center() {
  local row="$1" x y w h result
  read -r x y w h <<< "$row"
  [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null || return 1
  rm -f "$out/video-sample.png"
  if screencapture -x -t png -R "$x,$y,$w,$h" "$out/video-sample.png" 2> /dev/null && [ -s "$out/video-sample.png" ]; then
    result="$(run_tool vivid "$out/video-sample.png" "$x" "$y" "$w" "$h")"
    rm -f "$out/video-sample.png"
    note "video: colours in the row $row: $result" >&2
    if [[ "$result" == vivid*" at "* ]]; then
      result="${result#* at }"
      echo "${result%% span*}"
      return 0
    fi
  fi
  echo "$((x + w - 170)) $((y + h / 2))"
}

video_moves() {
  local what="$1" region="$2" name="$3" x y w h result share best="0.000"
  read -r x y w h <<< "$region"
  if ! [ "${h:-x}" -eq "${h:-x}" ] 2>/dev/null; then
    verdict "video-plays-$name" "FAIL ($what: no region to look at, got '$region')"
    return 1
  fi
  for _ in 1 2 3 4 5 6; do
    screencapture -x -t png -R "$x,$y,$w,$h" "$out/video-a.png" 2> /dev/null
    sleep 0.6
    screencapture -x -t png -R "$x,$y,$w,$h" "$out/video-b.png" 2> /dev/null
    result="$(run_tool diff "$out/video-a.png" "$out/video-b.png")"
    share="${result%% *}"
    if awk -v a="$share" -v b="$best" 'BEGIN { exit !(a + 0 > b + 0) }'; then best="$share"; fi
    awk -v a="$best" 'BEGIN { exit !(a + 0 > 0.05) }' && break
  done
  rm -f "$out/video-a.png" "$out/video-b.png"
  note "video $name: at most $best of $x,$y ${w}x$h changed between shots 0.6 s apart"
  if awk -v a="$best" 'BEGIN { exit !(a + 0 > 0.02) }'; then
    verdict "video-plays-$name" pass
  else
    verdict "video-plays-$name" "FAIL ($what does not move: at most $best of the picture changed)"
  fi
}

video() {
  local mode="$1" tag="$2" w="$3" h="$4" paste="${5:-}" agent="${agents[4]:-}" row x y wx wy ww wh at tree result tile pane region
  [ -n "$agent" ] || return 0
  look "$mode"
  quit_app
  start "$mode-$tag-video" "$w" "$h" || return 1
  open_chat "$agent" chat 3
  video_reveal "Video clip.mp4"
  sleep 2
  tree="$out/ui-tree-$tag-video-$mode.txt"
  run_tool tree "$(app_pid)" > "$tree"
  row="$(video_row "Video clip.mp4")"
  if [ -z "$row" ]; then
    shot "$tag-video-no-bubble-$mode"
    verdict "video-bubble-$mode" "FAIL (no message with Video clip.mp4 in the chat; see $(basename "$tree"))"
    quit_app
    return 1
  fi
  shot "$tag-video-chat-$mode"
  if grep -qF "Video clip.mp4, 0:04" "$tree"; then verdict "video-bubble-duration-$mode" pass; else verdict "video-bubble-duration-$mode" "FAIL (the bubble does not say Video clip.mp4, 0:04; see $(basename "$tree"))"; fi
  if grep -qF "Video portrait.mov" "$tree"; then verdict "video-portrait-$mode" pass; else verdict "video-portrait-$mode" "FAIL (no Video portrait.mov in the chat)"; fi

  at="$(video_tile_center "$row")"
  read -r x y <<< "$at"
  note "video: click on the tile at $x,$y (row $row): $(run_tool clicks "$x" "$y" 1)"
  for _ in $(seq 1 24); do
    seen "=Close" && break
    sleep 0.25
  done
  if ! seen "=Close"; then
    shot "$tag-video-click-missed-$mode"
    note "video: the click did not open the player; pressing the message instead: $(run_tool press "$(app_pid)" "*Video clip.mp4")"
    for _ in $(seq 1 24); do
      seen "=Close" && break
      sleep 0.25
    done
  fi
  if seen "=Close"; then
    verdict "video-player-opens-$mode" pass
    sleep 0.5
    read -r wx wy ww wh <<< "$(gif_window)"
    video_moves "the video in the player" "$((wx + ww / 6)) $((wy + wh / 4)) $((ww * 2 / 3)) $((wh / 2))" "player-$mode"
    shot "$tag-video-player-$mode"
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-video-player-$mode.txt"
    press "=Close" || run_tool key escape > /dev/null
    sleep 1.5
    if seen "=Close"; then
      run_tool key escape > /dev/null
      sleep 1
    fi
    if seen "=Close"; then verdict "video-player-closes-$mode" "FAIL (the player is still open after Close and Escape)"; else verdict "video-player-closes-$mode" pass; fi
  else
    shot "$tag-video-no-player-$mode"
    verdict "video-player-opens-$mode" "FAIL (the video did not open after a click at ${at:-nothing})"
  fi

  if reveal_link "~/crew-snapshot/clip.mp4"; then
    for _ in $(seq 1 24); do
      seen "=Close the file" && break
      sleep 0.25
    done
    sleep 2
    shot "$tag-video-pane-$mode"
    run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-video-pane-$mode.txt"
    read -r pane _ <<< "$(run_tool center "$(app_pid)" "Resize the file pane")"
    if ! seen "=Close the file"; then
      verdict "video-pane-$mode" "FAIL (the file pane did not open)"
    elif seen "=Video clip.mp4" || grep -qE '\] (Play|Pause)( \||$)' "$out/ui-tree-$tag-video-pane-$mode.txt"; then
      verdict "video-pane-$mode" pass
    else
      verdict "video-pane-$mode" "FAIL (no player in the file pane; see ui-tree-$tag-video-pane-$mode.txt)"
    fi
    region="$(run_tool frame "$(app_pid)" "=Video clip.mp4")"
    read -r x y w h _ <<< "$region"
    if press "=Play" AXButton; then
      video_moves "the video in the file pane" "$x $y $w $h" "pane-$mode"
      shot "$tag-video-pane-playing-$mode"
    else
      verdict "video-plays-pane-$mode" "FAIL (no Play button in the file pane)"
    fi
    press "=Close the file" > /dev/null || true
    sleep 1
  else
    verdict "video-pane-$mode" "FAIL (no link to ~/crew-snapshot/clip.mp4)"
  fi

  if [ -n "$paste" ]; then
    local before now
    before="$(db "SELECT count(*) FROM files WHERE name = 'clip.mp4' AND message_id IS NOT NULL")"
    note "copy video: $(run_tool copyfile "$HOME/crew-snapshot/clip.mp4")"
    note "pasteboard: $(limit 10 osascript -l JavaScript -e 'ObjC.import("AppKit"); ObjC.deepUnwrap($.NSPasteboard.generalPasteboard.types).join(",")' 2>&1)"
    note "composer: $(run_tool click "$(app_pid)" "Message" AXTextArea)"
    sleep 0.5
    note "focused: $(run_tool focused "$(app_pid)")"
    run_tool key v command > /dev/null
    for _ in $(seq 1 30); do
      seen "clip.mp4, " && break
      sleep 0.25
    done
    if ! seen "clip.mp4, "; then
      run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-video-paste-first-$mode.txt"
      note "video paste: no tile after the first ⌘V; again: $(run_tool click "$(app_pid)" "Message" AXTextArea), focused $(run_tool focused "$(app_pid)")"
      run_tool key v command > /dev/null
    fi
    for _ in $(seq 1 60); do
      seen "clip.mp4, ready" && break
      sleep 0.25
    done
    sleep 1
    tile="$(run_tool frames "$(app_pid)" "=Remove clip.mp4" | tail -1)"
    note "video paste: tile corner $tile"
    shot "$tag-video-paste-tile-$mode"
    if seen "clip.mp4, ready"; then
      verdict "video-paste-tile-$mode" pass
      run_tool key return > /dev/null
      for _ in $(seq 1 30); do
        now="$(db "SELECT count(*) FROM files WHERE name = 'clip.mp4' AND message_id IS NOT NULL")"
        [ "$now" -gt "$before" ] 2>/dev/null && break
        sleep 0.5
      done
      result="$(file_row "clip.mp4")"
      note "video paste: clip.mp4 sent $before before, $now after; the newest row: $result"
      if [ "$now" -gt "$before" ] 2>/dev/null && [[ "$result" == "video/mp4 "* ]]; then verdict "video-paste-uploads-$mode" pass; else verdict "video-paste-uploads-$mode" "FAIL (sent $before before and $now after, the newest row is $result)"; fi
      sleep 2
      shot "$tag-video-paste-sent-$mode"
    else
      run_tool tree "$(app_pid)" > "$out/ui-tree-$tag-video-paste-$mode.txt"
      verdict "video-paste-tile-$mode" "FAIL (no clip.mp4 tile ready in the composer after ⌘V)"
    fi
  fi
  quit_app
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
defaults write "$prefs" crewDraftsReset -bool true
note "defaults: $(defaults read "$prefs" 2>&1 | tr '\n' ' ')"

if want screen; then
  screen_fit dark
fi
if want health; then
  health dark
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
if want secrets; then
  secrets dark 47-wide 1470 920
  secrets light 48-default "$width" "$height"
fi
if want question; then
  other_answer dark 22-wide 1470 920
  other_answer light 23-default "$width" "$height"
fi
if [[ ",$steps," == *",documents,"* ]]; then
  documents dark 63-wide 1470 920
  documents light 64-default "$width" "$height"
fi
if [[ ",$steps," == *",pdf,"* ]]; then
  pdf_text dark 65-wide 1470 920
  pdf_text light 66-default "$width" "$height"
fi
if want select; then
  select_text dark 20-wide 1470 560
  select_text light 21-narrow 1000 520
fi
if want jump; then
  jump dark 42-wide 1470 560
  jump light 43-narrow 1000 520
  arrivals dark 50-wide 1470 560
  arrivals light 51-narrow 1000 520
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
if want composer; then
  composer_scroll light 44-default "$width" "$height"
  composer_scroll dark 45-wide 1470 920
fi
if want page; then
  page_default light 46-default "$width" "$height"
fi
if want drafts; then
  drafts light 52-default "$width" "$height"
  drafts dark 53-wide 1470 920 offline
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
if want picture; then
  picture dark 50-wide 1470 920 unguarded 4
  picture dark 50-wide 1470 920 guarded 10
  picture light 51-narrow 900 600 guarded 6
fi
if want gif; then
  gif dark 52-wide 1470 920
  gif light 53-narrow 900 600
fi
if want hits; then
  hits dark 54-default
fi
if want video; then
  video dark 55-wide 1470 920 paste
  video light 56-narrow 900 600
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
if want flock; then
  flock_view dark 47-wide 1470 920
  flock_view light 48-default "$width" "$height" keys
  flock_view light 49-narrow 900 600
fi
if [[ ",$steps," == *",search,"* ]]; then
  search_menu together
  search_menu alone
  search_menu removed
  search_menu untouched
  search dark 67-wide 1470 920
  search light 68-default "$width" "$height"
fi
if [[ ",$steps," == *",behind,"* ]]; then
  behind light 62-default "$width" "$height"
fi
if [[ ",$steps," == *",history,"* ]]; then
  steady dark 59-wide 1470 920
  send_scene dark 60-wide 1470 920 8
  send_scene light 61-narrow 1000 620 4
  stays dark 57-wide 1470 920
  read_elsewhere light 58-default "$width" "$height"
fi
look light

limit 180 log show --style compact --last 15m --predicate "process == \"$process\"" > "$out/app-unified.log" 2>&1 || true
ls -1 "$out" | tee -a "$notes"
if [ -n "$screen_failed" ]; then
  note "screen checks failed:$screen_failed"
fi
if [ -n "$reply_failed" ]; then
  note "reply checks failed:$reply_failed"
fi
if [ -n "$jump_failed" ]; then
  note "jump-down checks failed:$jump_failed"
fi
if [ -n "$health_failed" ]; then
  note "health checks failed:$health_failed"
fi
if [ -n "$composer_failed" ]; then
  note "composer checks failed:$composer_failed"
fi
if [ -n "$page_failed" ]; then
  note "agent page checks failed:$page_failed"
fi
if [ -n "$flock_failed" ]; then
  note "flock checks failed:$flock_failed"
fi
if [ -n "$secret_failed" ]; then
  note "secret card checks failed:$secret_failed"
fi
if [ -n "$picture_failed" ]; then
  note "picture pane checks failed:$picture_failed"
fi
if [ -n "$drafts_failed" ]; then
  note "draft checks failed:$drafts_failed"
fi
if [ -n "$behind_failed" ]; then
  note "slow link checks failed:$behind_failed"
fi
if [ -n "$gif_failed" ]; then
  note "gif checks failed:$gif_failed"
fi
if [ -n "$hit_failed" ]; then
  note "hit test checks failed:$hit_failed"
fi
if [ -n "$video_failed" ]; then
  note "video checks failed:$video_failed"
fi
if [ -n "$document_failed" ]; then
  note "document checks failed:$document_failed"
fi
if [ -n "$search_failed" ]; then
  note "chat search checks failed:$search_failed"
fi
if [ -n "$search_failed" ] || [ -n "$reply_failed" ] || [ -n "$screen_failed" ] || [ -n "$jump_failed" ] || [ -n "$health_failed" ] || [ -n "$composer_failed" ] || [ -n "$page_failed" ] || [ -n "$flock_failed" ] || [ -n "$secret_failed" ] || [ -n "$picture_failed" ] || [ -n "$gif_failed" ] || [ -n "$video_failed" ] || [ -n "$hit_failed" ] || [ -n "$drafts_failed" ] || [ -n "$behind_failed" ] || [ -n "$document_failed" ]; then
  exit 1
fi
