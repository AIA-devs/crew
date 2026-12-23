#!/bin/bash
set -uo pipefail
out="$UI_DIR/probe"
mkdir -p "$out" "$RUNNER_TEMP/wide-home" "$RUNNER_TEMP/wide-config"
sed -i '' -e 's/leftPercent: round1(100 - (top?.usedPercent ?? 0))/leftPercent: 100/' -e 's/spent24h: input.spent.spent24h/spent24h: 46/' server/usage.ts
git diff --stat server/usage.ts
CREW_CONFIG_DIR="$RUNNER_TEMP/wide-config" CREW_HOME="$RUNNER_TEMP/wide-home" CREW_PORT=4832 \
  CREW_T3=fake CREW_VOICE=fake CREW_USAGE=fake CREW_HOST=127.0.0.1 CREW_AGENTS=ios/Scripts/snapshot-agents.json \
  nohup node --no-warnings server/main.ts > "$out/wide-server.log" 2>&1 &
sleep 5

header() {
  local udid="$1" label="$2" port="$3"
  TEST_RUNNER_CREW_SOCKET="ws://127.0.0.1:$port/ws" xcodebuild test-without-building \
    -project ios/Crew.xcodeproj -scheme CrewUITests -destination "platform=iOS Simulator,id=$udid" -derivedDataPath build-ui \
    -resultBundlePath "$out/$label.xcresult" -only-testing:CrewUITests/LookTests/testTheListHeaderKeepsItsFourButtons \
    > "$out/$label.log" 2>&1
  echo "$label: $(grep -E "Test Case.*(passed|failed)|error:" "$out/$label.log" | cut -c1-300 | tr '\n' ' ')" | tee -a "$out/result.txt"
  xcrun xcresulttool export attachments --path "$out/$label.xcresult" --output-path "$out/$label" > /dev/null 2>&1 || true
  rm -rf "$out/$label.xcresult"
}

xcrun simctl terminate "$SIM_UDID" dev.aiadevs.crew > /dev/null 2>&1
xcrun simctl ui "$SIM_UDID" appearance dark
sleep 3
xcrun simctl io "$SIM_UDID" screenshot "$out/dark-home.png" > /dev/null 2>&1
xcrun simctl launch "$SIM_UDID" dev.aiadevs.crew > /dev/null 2>&1 &
for step in 1 2 3 4 5 6; do xcrun simctl io "$SIM_UDID" screenshot "$out/dark-launch-$step.png" > /dev/null 2>&1; done
xcrun simctl ui "$SIM_UDID" appearance light

header "$SIM_UDID" wide-420 4832
xcrun simctl shutdown "$SIM_UDID"

new=$(xcrun simctl list runtimes available -j | jq -r '[.runtimes[] | select(.identifier | test("iOS-26"))] | sort_by(.version | split(".") | map(tonumber)) | last | .identifier // empty')
old=$(xcrun simctl list runtimes available -j | jq -r '[.runtimes[] | select(.identifier | test("iOS-18"))] | sort_by(.version | split(".") | map(tonumber)) | last | .identifier // empty')
echo "runtimes: $new $old" | tee -a "$out/result.txt"

phone() {
  local label="$1" type="$2" runtime="$3" udid
  [ -n "$runtime" ] || { echo "$label: no runtime" | tee -a "$out/result.txt"; return; }
  udid=$(xcrun simctl create "$label" "$type" "$runtime" 2>> "$out/create.log") || { echo "$label: $type not available" | tee -a "$out/result.txt"; return; }
  xcrun simctl boot "$udid"
  xcrun simctl bootstatus "$udid" -b > /dev/null 2>&1
  header "$udid" "$label-usual" 4831
  header "$udid" "$label-wide" 4832
  xcrun simctl shutdown "$udid"
  xcrun simctl delete "$udid"
}

phone ios26-375 "iPhone 13 mini" "$new"
phone ios26-390 "iPhone 16e" "$new"
phone ios18-375 "iPhone 13 mini" "$old"
cat "$out/result.txt"
