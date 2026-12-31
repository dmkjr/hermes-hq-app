#!/usr/bin/env bash
# Launch only the simulator preview, on a new device without any user accounts.
set -euo pipefail
root="$PWD"
# Run npm run build:ios -- --profile-simulator, then HQ_SIM_LINKED_BOTS=stress npm run test:ios-native.
# HQ_SIM_LINKED_A11Y=1 adds app-only accessibility overrides. Leave simulator settings alone.
preview=ios-simulator
if [[ "${HQ_SIM_LINKED_BOTS:-0}" == stress ]]; then preview=ios-profile; fi
# HQ_SIM_HQ_MAC=1 pairs with HQ's own Bots on a stand-in Mac. Build its app with npm run build:ios -- --debug-simulator.
if [[ "${HQ_SIM_HQ_MAC:-0}" == 1 ]]; then preview=ios-debug; fi
app="${HQ_SIM_APP:-$PWD/release/$preview/HQ Bot.app}"
test -f "$app/Info.plist"
identity="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")"
test "$identity" = com.hqbot.mobile.preview
for ext in HermesHQNotifications HermesHQShare HermesHQTalkActivity; do
  test -e "$app/PlugIns/$ext.appex/Info.plist"
done
codesign --verify --deep --strict "$app"
if [[ "${HQ_SIM_LINKED_BOTS:-0}" == 1 || "$preview" == ios-profile || "${HQ_SIM_REDUCE_TRANSPARENCY:-0}" == 1 || "${HQ_SIM_CONNECTIONS:-0}" == 1 || "${HQ_SIM_THEMES:-0}" == openclaw || "${HQ_SIM_HQ_MAC:-0}" == 1 ]]; then
  # These hooks are Debug-only. Reject Release before starting a simulator or entering a fixture key.
  python3 -B - "$app" <<'PYTHON'
import mmap, os, plistlib, sys
from pathlib import Path
app = Path(sys.argv[1])
name = plistlib.loads((app / "Info.plist").read_bytes())["CFBundleExecutable"]
binary = app / (name + ".debug.dylib")
with (binary if binary.is_file() else app / name).open("rb") as source:
    with mmap.mmap(source.fileno(), 0, access=mmap.ACCESS_READ) as code:
        for flag, value, hook in (("HQ_SIM_REDUCE_TRANSPARENCY", "1", b"HQA11yReduceTransparency"),
                                  ("HQ_SIM_LINKED_BOTS", "1", b"HQDemoLinkedBots"),
                                  ("HQ_SIM_LINKED_BOTS", "stress", b"HQDemoLinkedStress"),
                                  ("HQ_SIM_HQ_MAC", "1", b"HQDebugMacBeside"),
                                  ("HQ_SIM_CONNECTIONS", "1", b"HQN_COMPOSIO_BASE"),
                                  ("HQ_SIM_THEMES", "openclaw", b"HQDebugThemeSide")):
            if os.getenv(flag) == value and code.find(hook) < 0:
                if flag == "HQ_SIM_LINKED_BOTS" and value == "stress":
                    raise SystemExit("Build the profiling preview with npm run build:ios -- --profile-simulator.")
                raise SystemExit(f"Set HQ_SIM_APP to the Debug simulator app to exercise {flag}.")
PYTHON
fi
runtime="${HQ_SIM_RUNTIME:-$(xcrun simctl list runtimes -j | node -e 'const r=JSON.parse(require("fs").readFileSync(0,"utf8")).runtimes.filter(x=>x.isAvailable&&/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9]+-[0-9]+$/.test(x.identifier)&&parseFloat(x.version)>=26);console.log((r.find(x=>x.version==="26.5")||r.at(-1))?.identifier||"")')}"
test -n "$runtime"
work="$(mktemp -d /tmp/hqb-native-qa.XXXXXXXX)"
type="${HQ_SIM_DEVICE:-com.apple.CoreSimulator.SimDeviceType.iPhone-16}"
device="$(xcrun simctl create "HQ Bot Preview $(basename "$work")" "$type" "$runtime")"
gateway=""
cleanup() {
  if [[ -n "$gateway" ]]; then
    kill "$gateway" >/dev/null 2>&1 || true
    kill -CONT "$gateway" >/dev/null 2>&1 || true # A test that failed while the Mac was silent left it stopped.
    wait "$gateway" >/dev/null 2>&1 || true
  fi
  xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
  xcrun simctl delete "$device"
}
trap cleanup EXIT
# Use the self-contained copy of HQ's synthetic gateway from the same revision as the app.
# This fixture binds to loopback, creates a throwaway account and never contacts a provider.
python3 -B - "$work" <<'PYTHON'
import subprocess, sys
from pathlib import Path
sys.path.insert(0, "scripts")
from workspace import SOURCE, REV
archive = Path(sys.argv[1]) / "fixture.tar"
subprocess.run(["git", "-C", SOURCE, "archive", "-o", archive, REV, "windows/ci/fixtures",
                "scripts/fixtures/composio-mock.py", "scripts/fixtures/openclaw-gateway.py",
                "scripts/fixtures/openclaw_pages_data.py"], check=True)
subprocess.run(["tar", "-C", archive.parent, "-xf", archive], check=True)
archive.unlink()
PYTHON
cd "$work"
echo "Simulator test artifacts at $work"
xcrun simctl boot "$device"
mkdir Host UITests
cp "$root"/tests/ios/*.swift UITests/
if [[ "${HQ_SIM_PARITY:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/parity.txt
fi
if [[ "${HQ_SIM_NAME_CHAT:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/name-chat.txt
fi
if [[ "${HQ_SIM_LINKED_BOTS:-0}" == 1 || "$preview" == ios-profile ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/linked-bots.txt
  if [[ "$preview" == ios-profile ]]; then
    touch UITests/linked-stress.txt
    if [[ "${HQ_SIM_LINKED_A11Y:-0}" == 1 ]]; then touch UITests/linked-a11y.txt; fi
  fi
fi
if [[ "${HQ_SIM_GBRAIN:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/gbrain.txt
fi
if [[ "${HQ_SIM_REDUCE_TRANSPARENCY:-0}" == 1 ]]; then
  echo YES > UITests/reduce-transparency.txt
fi
if [[ "${HQ_SIM_CONNECTIONS:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/connections.txt
fi
if [[ "${HQ_SIM_TILES:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/tiles.txt
fi
if [[ "${HQ_SIM_ICONS:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/icons.txt
fi
if [[ "${HQ_SIM_CARDS:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-dark}" > UITests/cards.txt
fi
if [[ "${HQ_SIM_CONTROLS:-0}" == 1 ]]; then
  touch UITests/controls.txt
fi
if [[ "${HQ_SIM_THEMES:-0}" == 1 || "${HQ_SIM_THEMES:-0}" == openclaw ]]; then
  echo "${HQ_SIM_APPEARANCE:-dark}" > UITests/themes.txt
  if [[ "$HQ_SIM_THEMES" == openclaw ]]; then touch UITests/openclaw.txt; fi
fi
if [[ "${HQ_SIM_MENUS:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/menus.txt
fi
if [[ "${HQ_SIM_MEMO:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/memo.txt
fi
if [[ "${HQ_SIM_MORE:-0}" == watcher ]]; then
  touch UITests/task-watcher.txt
  export HQ_SIM_MORE=1
fi
if [[ "${HQ_SIM_MORE:-0}" == limits ]]; then
  touch UITests/limits.txt
  export HQ_SIM_MORE=usage
fi
if [[ "${HQ_SIM_MORE:-0}" == usage || "${HQ_SIM_MORE:-0}" == usage-empty || "${HQ_SIM_MORE:-0}" == usage-openrouter ]]; then
  if [[ "$HQ_SIM_MORE" == usage-openrouter ]]; then touch UITests/usage-openrouter.txt; fi
  if [[ "$HQ_SIM_MORE" == usage-empty ]]; then touch UITests/usage-empty.txt; fi
  touch UITests/usage-placement.txt
  export HQ_SIM_MORE=1
fi
if [[ "${HQ_SIM_GUIDE:-0}" == 1 ]]; then
  touch UITests/guide.txt
  if [[ "${HQ_SIM_GUIDE_A11Y:-0}" == 1 ]]; then touch UITests/guide-a11y.txt; fi
  export HQ_SIM_MORE=1
fi
if [[ "${HQ_SIM_MORE:-0}" == 1 || "${HQ_SIM_UPDATES:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/more.txt
  if [[ "${HQ_SIM_UPDATES:-0}" == 1 ]]; then touch UITests/updates.txt; fi
fi
if [[ "${HQ_SIM_SESSIONS:-0}" == drawer ]]; then
  touch UITests/drawer.txt
  if [[ "${HQ_SIM_DRAWER_A11Y:-0}" == 1 ]]; then touch UITests/drawer-a11y.txt; fi
  export HQ_SIM_DRAWER=1 HQ_SIM_SESSIONS=1
fi
if [[ "${HQ_SIM_SESSIONS:-0}" == bots ]]; then
  # Nine Bots, for Bot chats in Sessions.
  touch UITests/bot-chats.txt
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/sessions.txt
fi
if [[ "${HQ_SIM_SESSIONS:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/sessions.txt
fi
if [[ "${HQ_SIM_SETUP:-0}" == 1 || "${HQ_SIM_SETUP:-0}" == missing-model ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/setup.txt
  if [[ "$HQ_SIM_SETUP" == missing-model ]]; then touch UITests/setup-missing-model.txt; fi
fi
if [[ "${HQ_SIM_TOOLBARS:-0}" == 1 ]]; then
  touch UITests/toolbars.txt
fi
if [[ "${HQ_SIM_TASK_HELP:-0}" == 1 || "${HQ_SIM_TASK_HELP:-0}" == saved ]]; then
  touch UITests/task-help.txt
  if [[ "$HQ_SIM_TASK_HELP" == saved ]]; then touch UITests/saved-task.txt; fi
fi
if [[ -f UITests/toolbars.txt || -f UITests/task-help.txt || "${HQ_SIM_PAGE_INPUTS:-0}" == 1 || "${HQ_SIM_PAGE_INPUTS:-0}" == toggle || "${HQ_SIM_MAIN_BOT:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/page-inputs.txt
  if [[ "${HQ_SIM_PAGE_INPUTS:-0}" == toggle ]]; then touch UITests/page-toggle.txt; fi
  if [[ "${HQ_SIM_MAIN_BOT:-0}" == 1 ]]; then touch UITests/main-bot.txt; fi
fi
if [[ "${HQ_SIM_THINKING:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/thinking.txt
fi
if [[ "${HQ_SIM_FACES:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/faces.txt
fi
if [[ "${HQ_SIM_HELPERS:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/helpers.txt
fi
if [[ "${HQ_SIM_QUESTIONS:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/questions.txt
fi
if [[ "${HQ_SIM_CONNECT_CARD:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/connect-card.txt
fi
if [[ "${HQ_SIM_BACKGROUND:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/background.txt
fi
if [[ "${HQ_SIM_HQ_MAC:-0}" == 1 ]]; then
  echo "${HQ_SIM_APPEARANCE:-light}" > UITests/hq-mac.txt
  echo "$work/hq-mac" > UITests/hq-mac-folder.txt
fi
port="$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')"
if [[ "${HQ_SIM_OPENCLAW:-0}" == 1 || "${HQ_SIM_OPENCLAW:-0}" == installed ]]; then
  # Real signed login on an isolated loopback fixture, including on Release.
  printf '%s\n' "${HQ_SIM_APPEARANCE:-light}" > UITests/claw-gateway.txt
  printf 'ws://127.0.0.1:%s' "$port" > UITests/claw-address.txt
  if [[ "$HQ_SIM_OPENCLAW" == installed ]]; then
    # Exercise the inventory-only route on gateways without either discovery method.
    touch UITests/claw-installed-only.txt
    cat >> scripts/fixtures/openclaw_pages_data.py <<'PYTHON'

ADVERTISED.remove("skills.search")
READS.pop("plugins.catalog.browse")
PYTHON
  else
    # The archived fixture advertises ClawHub without a sample result. Seed the disposable copy.
    cat >> scripts/fixtures/openclaw_pages_data.py <<'PYTHON'

READS["skills.search"] = {"results": [{"slug": "studio-brief", "displayName": "Studio Brief",
                                      "summary": "Summarize this week’s project notes."}]}
PYTHON
  fi
  if [[ "${HQ_SIM_PARITY:-0}" == 1 ]]; then
    # Only the disposable loopback server gets the matching chat.
    cp "$root/tests/ios/parity.py" scripts/fixtures/parity.py
    cat >> scripts/fixtures/openclaw_pages_data.py <<'PYTHON'

import parity
install_pages = install
def install(state):
    install_pages(state)
    state.history["agent:otto:main"] = parity.messages(1000)
    state.sessions["agent:otto:main"]["lastMessagePreview"] = parity.lines[-1]
    READS["question.list"] = {"questions": []}
    for bot in state.agents:
        if bot["id"] == "otto":
            bot["identity"]["theme"] = parity.description
    # The stock pages fixture acknowledges agent writes without storing them.
    def save_model(params):
        with state.lock:
            agent = next(row for row in state.agents if row["id"] == params["agentId"])
            agent["model"] = {"primary": params["model"]}
        return {"ok": True, "agentId": agent["id"]}
    READS["agents.update"] = save_model
PYTHON
  fi
  python3 -B scripts/fixtures/openclaw-gateway.py --port "$port" --pages --log requests.log > fixture.log 2>&1 &
elif [[ -f UITests/hq-mac.txt ]]; then
  # HQ's own Bots with a scripted model, behind the real door for phones. No key, model or network.
  (cd "$root" && exec node --import tsx scripts/hq-phone-dev.ts --port "$port" --dir "$work/hq-mac") < /dev/null > fixture.log 2>&1 &
else
  HQ_FIXTURE_SIGN_IN="http://127.0.0.1:$port/login" python3 "$root/tests/ios/gateway.py" --hermes-cookies --port "$port" \
    --credentials "$work/UITests/fixture.json" > fixture.log 2>&1 &
fi
gateway=$!
xcrun simctl bootstatus "$device" > boot.log
kill -0 "$gateway" || { cat fixture.log; exit 1; }
if [[ "${HQ_SIM_REDUCE_MOTION:-0}" = 1 ]]; then
  xcrun simctl spawn "$device" defaults write com.apple.Accessibility ReduceMotionEnabled -bool YES
  xcrun simctl shutdown "$device"
  xcrun simctl boot "$device"
  xcrun simctl bootstatus "$device" >> boot.log
  xcrun simctl spawn "$device" defaults read com.apple.Accessibility ReduceMotionEnabled | grep -qx 1
fi
if [[ -f UITests/hq-mac.txt ]]; then
  # A face for the simulator's Face ID. The test shows it when HQ asks.
  xcrun simctl spawn "$device" notifyutil -s com.apple.BiometricKit.enrollmentChanged 1 -p com.apple.BiometricKit.enrollmentChanged
fi
xcrun simctl status_bar "$device" override --time "9:41" --batteryState charged --batteryLevel 100
if [[ -f UITests/controls.txt ]]; then
  xcrun simctl ui "$device" appearance "${HQ_SIM_APPEARANCE:-light}"
fi
if [[ -f UITests/themes.txt ]]; then
  bash "$root/scripts/check-native-themes.sh" "$device"
fi
if [[ -f UITests/faces.txt ]]; then
  bash "$root/scripts/check-face-compatibility.sh" "$device"
fi
xcrun simctl install "$device" "$app"
# The toggle and usage scenarios check the installation default. Other scenarios exercise
# visible inputs and must still be able to change the setting while running.
if [[ ! -f UITests/page-toggle.txt && ! -f UITests/usage-placement.txt ]]; then
  data="$(xcrun simctl get_app_container "$device" "$identity" data)"
  xcrun simctl spawn "$device" defaults write "$data/Library/Preferences/$identity" hq.showInputOutsideChats -bool YES
fi
cat > project.yml <<'YML'
name: MobileQA
settings:
  base:
    SWIFT_VERSION: '5.0'
    GENERATE_INFOPLIST_FILE: YES
    CODE_SIGNING_ALLOWED: NO
    TARGETED_DEVICE_FAMILY: '1,2'
    IPHONEOS_DEPLOYMENT_TARGET: '26.0'
targets:
  MobileQA:
    type: application
    platform: iOS
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: org.testhqbot.mobileqa
        INFOPLIST_KEY_UILaunchScreen_Generation: YES
    sources: [Host]
  MobileUITests:
    type: bundle.ui-testing
    platform: iOS
    sources: [UITests]
    settings:
      base:
        PRODUCT_BUNDLE_IDENTIFIER: org.testhqbot.mobileqa.uitests
        TEST_TARGET_NAME: MobileQA
    dependencies:
      - target: MobileQA
schemes:
  MobileQA:
    build:
      targets:
        MobileQA: all
    test:
      targets:
        - MobileUITests
YML
cat > Host/Main.swift <<'SWIFT'
import UIKit
@main class Host: UIResponder, UIApplicationDelegate {}
SWIFT
xcodegen generate
result=0
test_build=(xcodebuild)
if [[ "$preview" == ios-profile ]]; then test_build+=(-jobs 2); fi
"${test_build[@]}" -project MobileQA.xcodeproj -scheme MobileQA -destination "platform=iOS Simulator,id=$device" \
  -derivedDataPath "$work/build" -resultBundlePath "$work/native.xcresult" -parallel-testing-enabled NO test > build.log 2>&1 || result=$?
grep -E 'error:|^\*\* TEST|Executed [[:digit:]]+ test|Linked (scroll|accessibility|search)' build.log || tail -20 build.log
if [[ -d native.xcresult ]]; then
  xcrun xcresulttool export attachments --path native.xcresult --output-path screenshots
fi
if [[ -f UITests/linked-stress.txt ]]; then
  data="$(xcrun simctl get_app_container "$device" "$identity" data)"
  report="$data/Library/Caches/linked-profile.json"
  # Keep diagnostics from a completed chat even when a later assertion failed.
  if [[ "$result" != 0 && ! -f "$report" ]]; then exit "$result"; fi
  cp "$report" .
  python3 -B - <<'PYTHON'
import json, math
from pathlib import Path
report = json.loads(Path("linked-profile.json").read_text())
print(f"Linked chat 1000 rows {report['initial_rows_ms']:.2f} ms, edits between updates {report['edits_between_updates']}")
for key in ("apply_updated_us", "edit_us", "display_callback_ms"):
    samples = sorted(report[key])
    if not samples:
        raise SystemExit(f"Missing linked chat samples for {key}")
    print(f"{key} n={len(samples)} p50={samples[math.ceil(.5 * len(samples)) - 1]:.3f} "
          f"p95={samples[math.ceil(.95 * len(samples)) - 1]:.3f} max={samples[-1]:.3f}")
if not report["edits_between_updates"]:
    raise SystemExit("No draft edits landed between linked transcript updates.")
PYTHON
elif [[ "$result" == 0 && -f UITests/claw-gateway.txt ]]; then
  python3 -B - <<'PYTHON'
import json
from pathlib import Path
requests = [line.removeprefix("? ").split(" ", 1) for line in Path("requests.log").read_text().splitlines()]
methods = {method for method, _ in requests}
if Path("UITests/parity.txt").exists():
    required = {"agents.list", "sessions.list", "chat.history", "models.list"}
    if required - methods:
        raise SystemExit(f"Missing model picker reads: {sorted(required - methods)}")
    # Entering Otto's chat can mark it read. Reject every other session patch,
    # including a model or effort change sent alongside the read receipt.
    for method, params in requests:
        if method == "sessions.patch" and json.loads(params) != {"key": "agent:otto:main", "unread": False}:
            raise SystemExit("Browsing the model picker changed a chat setting.")
    updates = [json.loads(params) for method, params in requests if method == "agents.update"]
    if updates != [{"agentId": "otto", "model": "anthropic/claude-haiku-4"}]:
        raise SystemExit("Expected exactly one default model change for Otto.")
    writes = methods & {"chat.send", "config.patch", "question.resolve"}
    if writes or any(method.endswith(".approval.resolve") for method in methods):
        raise SystemExit("Changing the Bot default must leave the chat, gateway settings and approvals alone.")
    raise SystemExit(0)
expected = {"agents.list", "sessions.list", "chat.history", "chat.send", "workboard.cards.list",
            "skills.status", "plugins.list", "update.status"}
discovery = {"skills.search", "plugins.catalog.browse"}
if Path("UITests/claw-installed-only.txt").exists():
    if discovery & methods:
        raise SystemExit("The installed list requested a catalog the gateway does not support.")
else:
    expected.update(discovery)
missing = expected - methods
if missing:
    raise SystemExit(f"Missing OpenClaw calls: {sorted(missing)}")
if any(json.loads(params).get("agentId") != "otto" for method, params in requests if method == "skills.status"):
    raise SystemExit("The marketplace opened skills for a different agent.")
sent = [json.loads(params) for method, params in requests if method == "chat.send"]
if len(sent) != 1 or sent[0].get("sessionKey") != "agent:otto:main" or sent[0].get("message") != "Check in":
    raise SystemExit("Expected exactly one deliberate message to Otto's main chat.")
if "question.resolve" in methods or any(method.endswith(".approval.resolve") for method in methods):
    raise SystemExit("An OpenClaw request was answered without a decision.")
if methods.intersection({"update.run", "update.hold", "plugins.install", "plugins.setEnabled", "plugins.uninstall", "skills.install", "skills.update"}):
    raise SystemExit("Browsing the OpenClaw marketplace changed an installation.")
PYTHON
elif [[ "$result" == 0 && ( -f UITests/parity.txt || -f UITests/name-chat.txt || -f UITests/setup.txt || -f UITests/page-inputs.txt || -f UITests/questions.txt || -f UITests/tiles.txt || -f UITests/more.txt || -f UITests/gbrain.txt ) ]]; then
  # Check the fixture's history, including hidden turns that have no user bubble.
  python3 -B - "$port" <<'PYTHON'
import http.client, json, sys
from pathlib import Path
gateway = http.client.HTTPConnection("127.0.0.1", int(sys.argv[1]), timeout=5)
gateway.request("GET", "/__settings/state")
state = json.load(gateway.getresponse())
created = [w["params"].get("profile") for w in state["writes"] if w["method"] == "session.create"]
if Path("UITests/parity.txt").exists():
    updates = [w["params"] for w in state["writes"] if w["method"] == "POST /api/model/set"]
    if len(updates) != 1 or updates[0].get("scope") != "main" or any(
            updates[0].get(key, "default") != "default" for key in ("profile", "query_profile")
    ) or (updates[0].get("provider"), updates[0].get("model")) != ("anthropic", "claude-haiku-4"):
        raise SystemExit("Expected exactly one default model change for Otto.")
    if state["prompts"] or any(w["method"] in ("session.set_model", "session.mutate") or
            (w["method"] == "profiles.configure" and "model" in w["params"]) for w in state["writes"]):
        raise SystemExit("Changing the Bot default must leave the open chat alone.")
elif Path("UITests/name-chat.txt").exists():
    edits = [w['params'] for w in state['writes'] if w['method'] in ('session.title', 'session.mutate')]
    if created != ['default'] or len(edits) != 1 or edits[0].get('operation') != 'rename':
        raise SystemExit("Expected one new chat and one revision-checked rename.")
    if ('Studio review' not in state['profiles']['default']['chats'] or
            state['prompts'] != [dict(profile='default', session=edits[0]['session_id'], text='Check samples')]):
        raise SystemExit("Expected one deliberate first message in the newly named chat.")
elif Path("UITests/questions.txt").exists():
    responses = [w["params"] for w in state["writes"] if w["method"] == "clarify.respond"]
    if [p['text'] for p in state['prompts']] != ['Check samples', 'Check delivery']:
        raise SystemExit("Dismissing a question posted an extra message.")
    if len(responses) != 2 or responses[0].get('answer') != '' or responses[0].get('prompt_id') != 'quantity' or responses[0].get('execution_generation') != 2:
        raise SystemExit("Expected one quiet dismissal on the original live prompt.")
    if responses[1].get('prompt_id') != 'delivery' or responses[1].get('answer') != 'Please explain the context and options in chat first before asking me to choose.':
        raise SystemExit("Expected an explicit request for context on the second prompt.")
elif Path("UITests/task-help.txt").exists():
    prompts = state["prompts"]
    if created != ["ivy"] or len(prompts) != 1 or prompts[0]["profile"] != "ivy" or not all(
            word in prompts[0]["text"] for word in ("ask me which parts", "Review the samples", "(Task id ")):
        raise SystemExit("Expected exactly one shared task request in a new chat with Ivy.")
elif Path("UITests/main-bot.txt").exists():
    submitted = [(p["profile"], p["session"], p["text"]) for p in state["prompts"]]
    if created or submitted != [("ivy", state["profiles"]["ivy"]["chat"], "Check the new samples")]:
        raise SystemExit("Expected one reply in Ivy’s primary chat and no new session.")
elif state["prompts"]:
    raise SystemExit("Opening or editing a draft submitted a prompt without Send.")
elif Path("UITests/task-watcher.txt").exists() and created:
    raise SystemExit("Opening a watched task created a chat before Send.")
elif Path("UITests/page-inputs.txt").exists() and created:
    raise SystemExit("Opening a draft from Bots created a session before Send.")
PYTHON
fi
exit "$result"
