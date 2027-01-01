"""Build HQ's native Mac tools alongside HQ Bot from a clean public source archive."""
import argparse
import importlib.util
import json
import os
import plistlib
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from localization import write_strings
from mac_arch import APPLE_ARCH, catalyst_settings, mac_arch

BASE = Path(__file__).resolve().parent.parent
BUILD = BASE / 'release/workspace'
REV = '96104dafcd1227c34a49a52be01d16fe55af7d4c'
SOURCE = Path(os.getenv('HQ_WORKSPACE_SOURCE', Path.home() / 'Projects/hermes-hq-app'))
NAME = 'HQ Workspace'
FACE_PATCHES = [BASE / 'native' / patch for patch in
                ('phone-faces.patch', 'hq-face-model.patch', 'hq-face-art.patch', 'hq-face-badges.patch')]


# HQ 2 lives in a folder of a larger repository. Git run inside it would find that repository:
# git apply then treats this folder as a subdirectory and skips hunks, and the source archive's own
# checks read the outer repository's main. Stop repository discovery above HQ 2 for every step.
GIT_ENV = dict(os.environ, GIT_CEILING_DIRECTORIES=str(BASE.parent))


def run(*command, cwd=None):
    subprocess.run(command, cwd=cwd, check=True, env=GIT_ENV)


CHANGES = BASE / 'native/changes'


def change_parts(mobile, folder=CHANGES):
    """[(change name, part path without suffix)] in the order they go on: by date, then name. See native/AGENTS.md."""
    parts = []
    for change in sorted(p for p in folder.iterdir() if p.is_dir()) if folder.is_dir() else []:
        if not re.fullmatch(r'20\d\d-[01]\d-[0-3]\d-[a-z0-9]+(-[a-z0-9]+)*', change.name):
            raise SystemExit(f'Name native/changes/{change.name} like 2027-01-31-short-name.')
        names = {p.name for p in change.iterdir() if p.name != '.DS_Store'}
        if unknown := names - {part + end for part in ('all', 'mobile', 'mac') for end in ('', '.patch')}:
            raise SystemExit(f'native/changes/{change.name} has {", ".join(sorted(unknown))}. '
                             'Use all, mobile or mac, as a folder of new files or a .patch file.')
        parts += [(change.name, change / part) for part in ('all', 'mobile' if mobile else 'mac')]
    return parts


def apply_changes(src, mobile, folder=CHANGES):
    """One folder per change, so two pull requests never edit the same list."""
    for name, part in change_parts(mobile, folder):
        for file in sorted(p for p in part.rglob('*') if p.is_file() and p.name != '.DS_Store'):
            target = src / file.relative_to(part)
            if target.exists():
                raise SystemExit(f'native/changes/{name} adds {file.relative_to(part)}, which already exists. Patch it instead.')
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(file, target)
        patch = part.with_name(part.name + '.patch')
        if patch.is_file():
            try:
                run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), patch, cwd=BASE)
            except subprocess.CalledProcessError:
                raise SystemExit(f'native/changes/{name}/{patch.name} does not apply. Make it again from the app as '
                                 'assembled with every change before it.') from None


def own_bots(src):
    """Bots from the person's own Mac: included by default. Explicitly opt out with HQ_OWN_BOTS=0."""
    choice = os.environ.get('HQ_OWN_BOTS', '') or '1'
    if choice not in ('0', '1'):
        raise SystemExit('HQ_OWN_BOTS must be 0 or 1.')
    path = src / 'App/HQMac/HQOwnBots.swift'
    old, new = ('false', 'true') if choice == '1' else ('true', 'false')
    text = path.read_text()
    if text.count('static let on = ' + old) != 1:
        raise SystemExit('Review HQOwnBots.swift before using HQ_OWN_BOTS.')
    path.write_text(text.replace('static let on = ' + old, 'static let on = ' + new))
    if choice == '1':
        # Only this build asks for the camera, network and Face ID in words that name the Mac.
        plist = src / 'App/Info.plist'
        text = plist.read_text()
        for key, (english, *_) in json.loads((BASE / 'native/own-bots-permissions.json').read_text()).items():
            text, count = re.subn(f'(<key>{key}</key><string>)[^<]*', lambda m: m[1] + english, text)
            if count != 1:
                raise SystemExit('Review ' + key + ' in Info.plist before using HQ_OWN_BOTS.')
        plist.write_text(text)
        print('“Use Bots from my Mac” is on in this build.')


def configure_phone_provider(src):
    """Fill the public archive's phone-provider template before XcodeGen.

    Keep the client, tests and search vocabulary together. In particular, the
    two deliberately unroutable callbacks stay unroutable. Credentials remain
    scoped to this build's own Keychain service and to the signed-in account.
    """
    client = src / 'App/PhoneCalls/samplehostClient.swift'
    if 'https://api.samplehost.invalid/v2' not in client.read_text():
        raise ValueError('Unexpected phone provider template. Review the pinned archive.')
    files = [
        *(src / 'App/PhoneCalls').glob('*.swift'),
        src / 'App/AppModel.swift', src / 'App/Debug/DebugHooks.swift',
        src / 'App/Chat/Menus/ChatMenus.swift', src / 'HermesKit/Settings/SettingsSearch.swift',
        *(src / 'Tests').glob('PhoneCalls*.swift'),
        src / 'Tests/SecurityAppLogicTests.swift', src / 'Tests/OpenClaw/OpenClawSearchTests.swift',
        src / 'Tests/Settings/SettingsOrganizationTests.swift',
        src / 'Tests/StressRegressions/FeaturesPagesCallsStressRegressionTests.swift',
        src / 'Tests/Pages/More/MoreSearchTests.swift',
    ]
    for path in (src / 'scripts/e2e-phone-simulation.sh',src / 'scripts/fixtures/fake-samplehost.py'):
        source = path.read_text()
        path.write_text(source.replace('HQ_SAMPLEHOST_BASE_URL', 'HQ_SAMPLEHOST_BASE_URL'))
    for path in files:
        source = path.read_text()
        if 'samplehost' not in source.lower():
            continue
        text = source.replace('samplehost.invalid', 'samplehost.invalid').replace('SAMPLEHOST', 'SAMPLEHOST')
        for suffix in ('HasValidWebhookURL', 'SessionID', '404WithJSONBody', 'SearchOpens'):
            text = text.replace('samplehost' + suffix, 'samplehost' + suffix)
        text = text.replace('.samplehost', '.samplehost').replace('samplehost-', 'samplehost-')
        if path.name == 'SettingsSearch.swift':
            text = text.replace('"samplehost", "samplehst"', '"samplehost", "samplehst"')
        text = text.replace('samplehost', 'samplehost').replace('samplehst', 'samplehst')
        if text != source:
            path.write_text(text)
    source = client.read_text()
    for required in ('https://api.samplehost.invalid/v2', 'https://voice-events.invalid/hermes-hq',
                     'https://ask-owner.invalid/hermes-hq', 'HQ_SAMPLEHOST_BASE_URL'):
        if required not in source:
            raise ValueError('Unexpected phone client endpoint configuration')


def write_build_notes(src):
    """Bundle the release notes. A numbered TestFlight or App Store build needs its own first."""
    spec = importlib.util.spec_from_file_location('release_notes', BASE / 'scripts/release-notes.py')
    notes = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(notes)
    numbered = os.environ.get('BUILD') if os.environ.get('HQ_ORIGINAL') == 'YES' else None
    try:
        rows = notes.bundle('ios', numbered)
    except notes.NotesError as error:
        raise SystemExit(str(error)) from None
    (src / 'App/Resources/releaseNotes.json').write_text(json.dumps(rows, ensure_ascii=False, indent=1) + '\n')


def add_interface_fonts(src):
    """Register the same offline faces as the desktop picker in the mobile archive."""
    families = BASE / 'src/fonts/families'
    resources = src / 'App/Resources'
    plist = src / 'App/Info.plist'
    # Xcode preprocesses #if directives in this template before it becomes a valid plist.
    info = plist.read_text()
    anchor = '<string>Oswald.ttf</string>'
    if info.count(anchor) != 1:
        raise ValueError('Review UIAppFonts in the pinned app')
    fonts = sorted(families.glob('*.ttf'))
    for font in fonts:
        shutil.copy2(font, resources / 'Fonts' / font.name)
    entries = ''.join(f'\n\t\t<string>{font.name}</string>' for font in fonts)
    plist.write_text(info.replace(anchor, anchor + entries))

    licenses = resources / 'Licenses/licenses.json'
    notices = json.loads(licenses.read_text())
    notices.append({'name': 'Interface fonts', 'version': '', 'license': 'OFL-1.1',
                    'text': (families / 'OFL.txt').read_text()})
    licenses.write_text(json.dumps(notices, ensure_ascii=False, indent=1) + '\n')


def assemble(src, mobile, *, profile=False):
    archive = src / 'source.tar'
    run('git', '-C', SOURCE, 'archive', '--format=tar', '-o', archive, REV)
    run('/usr/bin/tar', '-xf', archive, cwd=src)
    archive.unlink()
    entries = json.loads((BASE / 'native/places.json').read_text())
    places = [key for group in entries.values() for key in group]
    assert len(set(places)) == len(places)
    template = (BASE / 'native/WorkspaceRoute.swift').read_text()
    (src / 'App/WorkspaceRoute.swift').write_text(template.replace('[/* HQ_BOT_PLACES */]', json.dumps(places)))
    app = src / 'App/AppDelegate.swift'
    source = app.read_text()
    anchor = 'private func open(_ url: URL) {'
    assert source.count(anchor) == 1
    app.write_text(source.replace(anchor, anchor + '\n        #if targetEnvironment(macCatalyst)\n'
                                           '        if WorkspaceRoute.handle(url) { return }\n        #endif'))
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/preview-models.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/project-icons.patch', cwd=BASE)
    run('node', '--import', 'tsx', BASE / 'scripts/project-icons.mjs', src, cwd=BASE)
    # Only borrow the extension dependencies, never the original account identity.
    if mobile:
        # Patch only the disposable archive. Run from the project root because
        # git apply in a subdirectory silently skips files outside its prefix.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/phone-tabs.patch', BASE / 'native/phone-dock.patch',
            BASE / 'native/phone-bots.patch', BASE / 'native/phone-sessions.patch',
            BASE / 'native/phone-coding.patch',
            BASE / 'native/phone-bot-info.patch', *FACE_PATCHES,
            BASE / 'native/phone-models.patch', cwd=BASE)
        from face_art import generate
        generate(src / 'App/Heads/HQFaceArt.swift')
        shutil.copy2(BASE / 'native/PhoneDock.swift', src / 'App/Root/PhoneDock.swift')
        shutil.copy2(BASE / 'native/WorkViewPicker.swift', src / 'App/Kit/WorkViewPicker.swift')
        shutil.copy2(BASE / 'native/PhonePageInput.swift', src / 'App/Kit/PhonePageInput.swift')
        shutil.copy2(BASE / 'native/PhoneSessions.swift', src / 'App/Sessions/PhoneSessions.swift')
        shutil.copy2(BASE / 'native/ProjectCheckout.swift', src / 'App/Sessions/ProjectCheckout.swift')
        shutil.copy2(BASE / 'native/CodingHistory.swift', src / 'App/Sessions/CodingHistory.swift')
        shutil.copy2(BASE / 'native/PhoneBotInfo.swift', src / 'App/BotInfo/PhoneBotInfo.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/mobile-workspace.patch', BASE / 'native/phone-helpers.patch', cwd=BASE)
        overlay = src / 'project-original.yml'
        spec = overlay.read_text()
        assert 'HQ_IDENTITY_CHOICE: original' in spec
        overlay.write_text(spec.replace('HQ_IDENTITY_CHOICE: original', 'HQ_IDENTITY_CHOICE: native'))
        # Xcode embeds simulated entitlements in the Mach-O at link time.
        # Use only private simulator groups. No production team, provisioned
        # service or existing application group is involved in this preview.
        prefix = 'HQBOTLOCAL.com.hqbot.mobile.preview'
        # Keep the archived signing contracts available for inspection. Only
        # the simulator targets read these separate, unprovisioned groups.
        preview = src / 'HQBotSimulator'
        preview.mkdir()
        project_spec = src / 'project.yml'
        configuration = project_spec.read_text()
        for path, extension, groups in (
            ('App/Identity/HermesHQ-native.entitlements', '', ('', '.push', '.share', '.widgets')),
            ('NotificationService/NotificationService.entitlements', '.notifications', ('.push',)),
            ('ShareExtension/ShareExtension.entitlements', '.share', ('.share',)),
            ('TalkActivityWidget/HermesHQTalkActivity.entitlements', '.talk', ('.widgets', '.push')),
        ):
            template = path.replace('HermesHQ-native.', 'HermesHQ-$(HQ_IDENTITY).')
            setting = 'CODE_SIGN_ENTITLEMENTS: ' + template
            if configuration.count(setting) != 1:
                raise ValueError('Review the signing settings for ' + path)
            target = preview / Path(path).name
            configuration = configuration.replace(
                setting, 'CODE_SIGN_ENTITLEMENTS: ' + str(target.relative_to(src)))
            target.write_bytes(plistlib.dumps({
                'application-identifier': prefix + extension,
                'keychain-access-groups': [prefix + group for group in groups],
            }))
        project_spec.write_text(configuration)
    # The public archive pins “HQ” in English. Let the bundle display name
    # supplied by this build win everywhere, including localized memo notices.
    labels = src / 'App/Resources/en.lproj/InfoPlist.strings'
    lines = labels.read_text().splitlines(keepends=True)
    labels.write_text(''.join(line for line in lines
                              if not line.startswith(('"CFBundleDisplayName"', '"CFBundleName"'))))
    shutil.copy2(BASE / 'tests/ios-models/AutoPromptTests.swift', src / 'Tests/Chat/AutoPromptTests.swift')
    fixes = [BASE / 'native/attachment-runtime.patch',
             BASE / 'native/common-parity.patch', BASE / 'native/connections.patch', BASE / 'native/native-themes.patch',
             BASE / 'native/soft-cards.patch', BASE / 'native/appearance-reset.patch', BASE / 'native/mac-appearance.patch']
    if mobile:
        fixes.extend([BASE / 'native/mobile-parity.patch', BASE / 'native/phone-page-input.patch',
                      BASE / 'native/phone-quick-actions.patch', BASE / 'native/ios-more.patch',
                      BASE / 'native/phone-icons.patch'])
    fixes.append(BASE / 'native/compact-composer.patch')
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), *fixes, cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/chat-cards.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-composio.patch', cwd=BASE)
    shutil.copy2(BASE / 'native/ComposioBrowser.swift', src / 'App/ConnectApps/ComposioBrowser.swift')
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/hq-shared-themes.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-navigation.patch', BASE / 'native/tasks-today.patch',
            BASE / 'native/work-view-menus.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/task-planner.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/HQNavigation.swift', src / 'App/Root/HQNavigation.swift')
        run('node', '--import', 'tsx', BASE / 'scripts/ios-navigation.mjs', src, cwd=BASE)
        run('node', BASE / 'scripts/ios-icons.mjs', src)
        run('python3', 'scripts/check-default-icon.py', cwd=src)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/dashboard.patch', cwd=BASE)
        run('node', 'scripts/dashboard-ios.mjs', '--install', src, cwd=BASE)
    # One first run for the phone, tablet and Catalyst companion. Apply it
    # after the platform overlays, before XcodeGen indexes the asset catalog.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/onboarding.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/openclaw-hq.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-question-dismissals.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/question-context.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/queue-cancellation.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/voice-memo-text.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-approval-resume.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-chat-title.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-main-bot.patch', BASE / 'native/phone-bot-roster.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-share-chats.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/ShareDestinations.swift', src / 'ShareKit/ShareDestinations.swift')
        shutil.copy2(BASE / 'native/ShareChatPicker.swift', src / 'ShareExtension/ShareChatPicker.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/work-toolbars.patch', BASE / 'native/quick-thinking.patch',
            BASE / 'native/model-browser.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/tile-input.patch', BASE / 'native/chat-actions.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-page-input-preference.patch',
            BASE / 'native/phone-page-input-viewers.patch', BASE / 'native/phone-more-usage.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-marketplace.patch', BASE / 'native/plugin-badge.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-soft-edge.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-sheet-backdrop.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/SheetBackdrop.swift', src / 'App/Kit/SheetBackdrop.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-feature-colors.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-more-updates.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/MoreUpdates.swift', src / 'App/Pages/MoreUpdates.swift')
        shutil.copy2(BASE / 'native/MoreUsage.swift', src / 'App/Pages/MoreUsage.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/phone-expanded-usage-direction.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/BotChatInput.swift', src / 'App/Bots/BotChatInput.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-gbrain.patch',
            BASE / 'native/phone-appearance.patch', cwd=BASE)
        for name in ('GBrainAPI.swift', 'GBrainChat.swift', 'GBrainReader.swift'):
            shutil.copy2(BASE / 'native' / name, src / 'App/Capabilities/PluginPages' / name)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-page-actions.patch', cwd=BASE)
        shutil.copy2(BASE / 'src/shared/composioDirectory.json', src / 'App/Resources/composioDirectory.json')
        for name in ('connectorDirectory.json.gz', 'pickedConnectors.json', 'blockedConnectors.json'):
            shutil.copy2(BASE / 'src/shared' / name, src / 'App/Resources' / name)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-openclaw.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/PageQuickAction.swift', src / 'App/Kit/PageQuickAction.swift')
        shutil.copy2(BASE / 'native/PageActionSettings.swift', src / 'App/Settings/Appearance/PageActionSettings.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-linked-bots.patch',
            BASE / 'native/phone-linked-bots-demo.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/LinkedBots.swift', src / 'App/Bots/LinkedBots.swift')
        if profile:
            # Keep the stress transport and timing probes out of ordinary previews.
            run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
                BASE / 'native/phone-linked-bots-profile.patch', cwd=BASE)
            shutil.copy2(BASE / 'tests/ios-models/LinkedBotProfile.swift', src / 'App/Debug/LinkedBotProfile.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-session-draft.patch',
            BASE / 'native/phone-usage-placement.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/SessionDraft.swift', src / 'App/Sessions/SessionDraft.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/phone-job-safety.patch', BASE / 'native/phone-theme-search.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-config-regressions.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-live-regressions.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-chat-regressions.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-access-regressions.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-work-regressions.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-task-help.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-reply-photos.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-inline-page.patch', cwd=BASE)
        for name in ('InlinePagePlayer.swift', 'InlinePageWebView.swift'):
            shutil.copy2(BASE / 'native' / name, src / 'App/Chat/Cells' / name)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-hq2-guide.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-bot-swipe.patch',
            BASE / 'native/phone-linked-chat-ui.patch',
            BASE / 'native/phone-linked-bot-actions.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-chat-drawer.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/HQ2Guide.swift', src / 'App/WhatsNew/HQ2Guide.swift')
        shutil.copy2(BASE / 'src/shared/hq2Guide.json', src / 'App/Resources/hq2Guide.json')
        shutil.copytree(BASE / 'tests/ios-regressions', src / 'Tests/HQBotRegression')
    shutil.copy2(BASE / 'native/SetupGuide.swift', src / 'App/Onboarding/WelcomeView.swift')
    run('node', BASE / 'scripts/setup-art.mjs', src, cwd=BASE)
    configure_phone_provider(src)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-hermes-108.patch', cwd=BASE)
    # Hermes 1.0.8 took the sign-in token off its page; both apps read the host's owner-only token file.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/ssh-host-token.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-gpt-live-frameless.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
        BASE / 'native/openclaw-compatibility.patch', BASE / 'native/phone-group-hold.patch', cwd=BASE)
    if mobile:
        # Keep the test overlays after the provider substitutions they exercise.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/phone-memo-questions.patch', BASE / 'native/phone-navigation-tests.patch',
            BASE / 'native/phone-theme-tests.patch', BASE / 'native/phone-layout-face-tests.patch',
            BASE / 'native/phone-loopback-tests.patch', cwd=BASE)
        run('node', '--import', 'tsx', BASE / 'tests/ios/faces/native-vectors.mjs', src, cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1298-chat-cell-kind.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1286-approval-safety.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-linked-prompts.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-login-autofill.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-session-references.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/SessionReference.swift', src / 'App/Chat/SessionReference.swift')
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1239-queued-delivery.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1273-send-again.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1307-covered-chat-alerts.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1299-gateway-read-sync.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-977-background-unread.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1297-internal-bot-alerts.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1264-gateway-chat-panes.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1266-gateway-chat-settings.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1275-gateway-chat-state.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1249-pinned-bot-chats.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1253-gateway-bot-photos.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1259-recent-bots.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1272-all-gateways-view.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1280-gateway-chats-under.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1287-gateway-approvals.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
        BASE / 'native/phase0-group-mirror.patch',
        BASE / 'native/phase0-sync.patch',
        BASE / 'native/phase0-backup.patch',
        BASE / 'native/phase1-read.patch',
        BASE / 'native/phase2-sync.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/phase0-favorites.patch',
            BASE / 'native/phase1-claw.patch',
            BASE / 'native/phase1-media.patch',
            BASE / 'native/phase1-work.patch',
            BASE / 'native/phase1-chat.patch',
            BASE / 'native/phase1-face.patch',
            BASE / 'native/phase2-vault.patch',
            BASE / 'native/phase2-appearance.patch',
            BASE / 'native/phase2-mobile.patch',
            BASE / 'native/phase2-work.patch',
            BASE / 'native/phase2-media.patch',
            BASE / 'native/phase2-chat.patch',
            BASE / 'native/phase2-ext.patch',
            BASE / 'native/phase2-usage-test.patch', cwd=BASE)
    else:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            '--exclude=*/OpenClawBrowserView.swift',
            '--exclude=*/OpenClawConnection.swift',
            BASE / 'native/phase1-claw.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/phase1-claw-mac.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1265-helper-status.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1261-scheduled-replies.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1293-usage.patch',
        BASE / ('native/a tester-1293-mobile-usage.patch' if mobile else 'native/a tester-1293-mac-usage.patch'), cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1310-preview-intent.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1294-suggest-previews.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1311-context.patch',
        BASE / ('native/a tester-1311-mobile-context.patch' if mobile else 'native/a tester-1311-mac-context.patch'), cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1255-held-follow-ups.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1245-allowance.patch',
        BASE / ('native/a tester-1245-mobile-allowance.patch' if mobile else 'native/a tester-1245-mac-allowance.patch'), cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1247-limits.patch',
        BASE / ('native/a tester-1247-mobile-limits.patch' if mobile else 'native/a tester-1247-mac-limits.patch'), cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1277-limits-direction.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/favorite-tile-previews.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1137-task-watcher.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1225-talk-start.patch', cwd=BASE)
    if not mobile:
        # Match the existing iOS registration retry guard before applying the shared push changes.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            '--include=' + str(src.relative_to(BASE) / 'App/Notifications/PushRegistrar.swift'),
            BASE / 'native/phone-access-regressions.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1288-gateway-alerts.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1288-mobile-policy.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/openclaw-audit-fixes.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
        BASE / ('native/openclaw-audit-fixes-mobile.patch' if mobile else 'native/openclaw-audit-fixes-mac.patch'), cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-queue-context-tests.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/completion-volume.patch',
            BASE / 'native/phone-task-chats.patch', BASE / 'native/phone-fonts.patch', cwd=BASE)
        add_interface_fonts(src)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1329-thread-activity.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1327-usage-availability.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1328-gbrain-installed.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/usage-widgets-shared.patch',
        BASE / ('native/usage-widgets-mobile.patch' if mobile else 'native/usage-widgets-mac.patch'), cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1150-authority-rewind.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1226-talk-transcription.patch', cwd=BASE)
    if not mobile:
        # Share the phone's device-local engine lookup before adding gateway voice.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            '--include=' + str(src.relative_to(BASE) / 'App/Chat/Voice/TalkController.swift'),
            '--include=' + str(src.relative_to(BASE) / 'App/Chat/Voice/TalkMenus.swift'),
            BASE / 'native/phase2-media.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1227-gateway-live.patch', cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/a tester-1295-sessions.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/draft-chat-model.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/security-hardening.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/browser-handoff.patch', cwd=BASE)
    # Apply after platform patches so both variants use the same UI vocabulary.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/localization.patch',
        BASE / ('native/localization-ios.patch' if mobile else 'native/localization-mac.patch'), cwd=BASE)
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/phone-project-header.patch', BASE / 'native/phone-project-tests.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/openclaw-polish.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-build-notes.patch', cwd=BASE)
        # One app list and the chat's connection card.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-connect-apps.patch', cwd=BASE)
        for name, folder in (('AppDirectory.swift', 'HermesKit/Connectors'), ('ConnectionCards.swift', 'HermesKit/Chat'),
                             ('ConnectAppsList.swift', 'App/ConnectApps'), ('ConnectionCardView.swift', 'App/ConnectApps')):
            shutil.copy2(BASE / 'native' / name, src / folder / name)
        shutil.copy2(BASE / 'native/BuildNotes.swift', src / 'App/WhatsNew/BuildNotes.swift')
        write_build_notes(src)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-card-recovery.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/CardAccess.swift', src / 'App/Questions/CardAccess.swift')
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-grocery-order.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/GroceryOrder.swift', src / 'HermesKit/Shopping/GroceryOrder.swift')
        shutil.copy2(BASE / 'native/CartQuantitiesSheet.swift', src / 'App/Shopping/CartQuantitiesSheet.swift')
    # Choose Folder stays inside the one folder a hosted gateway shows.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/locked-folders.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
        BASE / 'native/teammate-dismissals.patch',
        BASE / 'native/tailscale-addresses.patch',
        BASE / 'native/read-aloud-locked.patch',
        BASE / 'native/new-chat-receipts.patch',
        BASE / 'native/screen-setup.patch',
        BASE / 'native/collapsed-reports-unread.patch',
        cwd=BASE)
    shutil.copy2(BASE / 'assets/HermesHQScreenSetup.zip', src / 'App/Resources/Screen/HermesHQScreenSetup.zip')
    # Copied chat text pastes as plain text, not percent-encoded.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/copy-plain-text.patch', cwd=BASE)
    if mobile:
        # A new line inside a list carries the list on.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/composer-lists.patch', cwd=BASE)
        # A session opens with one slide.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-session-open.patch', cwd=BASE)
        # Inbox is a page under More, and can be a tab.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-inbox.patch', cwd=BASE)
        # Match Inbox's hosting view, top gap and grouped navigation bar to the selected theme.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-inbox-theme.patch', cwd=BASE)
        # A late read clears only the banners it covers.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-read-clears.patch', cwd=BASE)
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
        BASE / 'native/chinese-approvals.patch',
        BASE / 'native/token-usage-name.patch',
        BASE / 'native/late-page-bar.patch',
        BASE / 'native/switched-off-usage.patch',
        BASE / 'native/task-changes.patch',
        BASE / 'native/proactivity-other-bots.patch',
        cwd=BASE)
    shutil.copy2(BASE / 'native/TaskPushWake.swift', src / 'App/Pages/Tasks/TaskPushWake.swift')
    if mobile:
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
            BASE / 'native/openclaw-limits-direction.patch', BASE / 'native/task-changes-event.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-hermes-110.patch', cwd=BASE)
    # A usage meter without a number says why, in the gateway add-on's words.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)),
        BASE / ('native/usage-reasons-mobile.patch' if mobile else 'native/usage-reasons-mac.patch'), cwd=BASE)
    # A chat opens from the normal history when Hermes can't run the performance plugin for its bot.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/history-fallback.patch', cwd=BASE)
    # A chat asks whether its own bot still works, not the default one, before it calls a quiet turn over.
    run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/quiet-turns.patch', cwd=BASE)
    if mobile:
        # OpenClaw's Sessions page: the Main chat's card, sections that say their newest chat, and what's next.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-openclaw-sessions.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/PhoneClawSessions.swift', src / 'App/Sessions/PhoneClawSessions.swift')
        # Sends matched by the id the server stored, blocked pages kept blocked offline, and the app's own source rules.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-test-health.patch', cwd=BASE)
        # Hermes' suggested next message is off until the person turns it on. Past messages are never suggested, and the
        # ones an earlier build saved are deleted at launch.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-prompt-suggestions.patch', cwd=BASE)
        # Tiles that draw themselves wear the theme chosen in the app, on the board, in widgets and while they run.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-tile-theme.patch', cwd=BASE)
        # Hermes' own notice over the silent answer to a voice conversation is not drawn as the bot's reply.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-voice-record-silence.patch', cwd=BASE)
        # Keep a single active turn on the push-backed Live Activity card in grouped mode until a second activity joins.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-live-single-turn-push.patch', cwd=BASE)
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-shopping-vault-loop.patch', cwd=BASE)
        # Kanban's Factory view: the same cards by where they stand in the work.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-kanban-factory.patch', cwd=BASE)
        shutil.copy2(BASE / 'native/KanbanFactory.swift', src / 'HermesKit/Pages/KanbanFactory.swift')
        # New cards can name a project, a time limit and a Bot to review them.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-kanban-build-cards.patch', cwd=BASE)
        # A bot's chat list leaves task chats to their tasks. Search and Unread still find them.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-drawer-task-chats.patch', cwd=BASE)
        # Hold bare Spacebar on a hardware keyboard in an open chat for push-to-talk (follows Mic Button mode).
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-space-push-to-talk.patch', cwd=BASE)
        # Up to three usage rings on the iPhone and iPad badge, so a daily limit stays beside the week and month.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-usage-three-rings.patch', cwd=BASE)
        # Back in the app with a chat on screen, its newest rows show as soon as they are read, before the gateway answers.
        run('git', 'apply', '--directory=' + str(src.relative_to(BASE)), BASE / 'native/phone-return-read.patch', cwd=BASE)
    # New work goes in native/changes, not in the list above.
    apply_changes(src, mobile)
    if mobile:
        own_bots(src)
    shutil.copy2(BASE / 'native/Localization.swift', src / 'App/Kit/HQCopy.swift')
    if not mobile:
        # The pinned iOS app declares an arm64-only capability. Catalyst also
        # copies this key into its Mac plist, even for an Intel executable.
        info = src / 'App/Info.plist'
        # This is a preprocessor template until Xcode builds it.
        data = info.read_text()
        requirement = '<key>UIRequiredDeviceCapabilities</key><array><string>arm64</string></array>'
        if data.count(requirement) != 1:
            raise ValueError('Review the pinned app’s required device capabilities.')
        info.write_text(data.replace(requirement, ''))
    write_strings(src)
    run('env', 'HQ_APP_STORE=NO', 'HQ_ORIGINAL=' + ('YES' if mobile else 'NO'),
        'xcodegen', 'generate', '-q', cwd=src)
    project = src / 'HermesHQNative.xcodeproj'
    resolved = project / 'project.xcworkspace/xcshareddata/swiftpm'
    resolved.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src / 'Package.resolved', resolved)
    return project


def simulator(src, project, destination=None, *, debug=False, profile=False):
    # Keep the stock phone and tablet targets, widgets, share and notification
    # extensions intact. The Mac-only deep link handler is compiled out here.
    # Profile the same isolated, fixture-capable preview. Keep Release and normal Debug unchanged.
    configuration = 'Debug' if debug or profile else 'Release'
    optimization = '-O' if profile else '-Onone'
    run('nice', '-n', '10', 'xcodebuild', '-project', project, '-scheme', 'HermesHQNative',
        '-destination', 'generic/platform=iOS Simulator', '-configuration', configuration,
        '-derivedDataPath', BUILD / 'ios-derived', '-onlyUsePackageVersionsFromResolvedFile',
        '-jobs', '4' if profile else '7', '-quiet', 'CODE_SIGNING_ALLOWED=YES', 'AD_HOC_CODE_SIGNING_ALLOWED=YES',
        'DEVELOPMENT_TEAM=', 'CODE_SIGN_IDENTITY=-', 'CODE_SIGN_STYLE=Manual',
        'COMPILER_INDEX_STORE_ENABLE=NO',
        'SWIFT_COMPILATION_MODE=incremental', 'SWIFT_OPTIMIZATION_LEVEL=' + optimization,
        'DEBUG_INFORMATION_FORMAT=dwarf', 'ARCHS=arm64', 'MARKETING_VERSION=2.0',
        'HQ_APP_BUNDLE_ID=com.hqbot.mobile.preview',
        'HQ_KEYCHAIN_SERVICE=com.hqbot.mobile.preview', 'HQ_URL_SCHEME=hqbot-mobile-preview',
        'HQ_URL_NAME=com.hqbot.mobile.preview', 'HQ_BUNDLE_DISPLAY_NAME=HQ Bot', 'build', cwd=src)
    product = BUILD / f'ios-derived/Build/Products/{configuration}-iphonesimulator/HermesHQNative.app'
    bundle = src / 'HQ Bot.app'
    run('/usr/bin/ditto', product, bundle)
    assert (bundle / 'hq2Guide.json').read_bytes() == (BASE / 'src/shared/hq2Guide.json').read_bytes()
    extensions = {p.stem for p in (bundle / 'PlugIns').glob('*.appex')}
    assert extensions >= {'HermesHQNotifications', 'HermesHQShare', 'HermesHQTalkActivity'}, extensions
    # A picker preview can load even when iOS cannot switch to its icon.
    alternates = {p.stem for p in (src / 'App/Resources/AppIcons').glob('*.icon')}
    info = plistlib.loads((bundle / 'Info.plist').read_bytes())
    for key in ('CFBundleIcons', 'CFBundleIcons~ipad'):
        icons = info[key]
        assert icons['CFBundlePrimaryIcon']['CFBundleIconName'] == 'AppIcon'
        assert set(icons['CFBundleAlternateIcons']) == alternates, key
    shutil.copy2(src / 'LICENSE', bundle / 'HQ-LICENSE.txt')
    run('codesign', '-s', '-', '--force', '--preserve-metadata=entitlements', '--timestamp=none', bundle)
    sections = subprocess.check_output(['otool', '-l', bundle / 'HermesHQNative'], text=True)
    assert '__entitlements' in sections, 'The iOS simulator requires embedded local Keychain entitlements.'
    run('codesign', '--verify', '--deep', '--strict', bundle)
    dest = (destination or BASE / 'release/ios-simulator') / bundle.name
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        shutil.rmtree(dest)
    bundle.rename(dest)
    print('Built simulator preview', dest)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--arch', choices=APPLE_ARCH)
    parser.add_argument('--local-v2', action='store_true', help='Use a separate Mac app identity for local v2 checks')
    parser.add_argument('--ios-simulator', action='store_true')
    preview = parser.add_mutually_exclusive_group()
    preview.add_argument('--debug-simulator', action='store_true', help='Build the simulator with local fixture hooks')
    preview.add_argument('--profile-simulator', action='store_true', help='Optimize Swift and keep local simulator fixture hooks')
    args = parser.parse_args()
    if args.local_v2 and args.ios_simulator:
        parser.error('--local-v2 is a Mac build')
    if args.profile_simulator and not args.ios_simulator:
        parser.error('--profile-simulator requires --ios-simulator')
    if args.debug_simulator and not args.ios_simulator:
        parser.error('--debug-simulator requires --ios-simulator')
    BUILD.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BUILD) as tmp:
        src = Path(tmp)
        project = assemble(src, args.ios_simulator, profile=args.profile_simulator)
        if args.ios_simulator:
            if args.profile_simulator:
                return simulator(src, project, BASE / 'release/ios-profile', profile=True)
            if args.debug_simulator:
                return simulator(src, project, BASE / 'release/ios-debug', debug=True)
            return simulator(src, project)
        name = 'HQ Bot 2 Local Workspace' if args.local_v2 else NAME
        identity = 'com.hqbot.local2.mac.workspace' if args.local_v2 else 'com.hqbot.desktop.workspace'
        scheme = 'hqbot-local2-workspace' if args.local_v2 else 'hqbot-workspace'
        if args.local_v2:
            route = src / 'App/WorkspaceRoute.swift'
            template = route.read_text()
            if template.count('"hqbot-workspace"') != 1:
                raise RuntimeError('Check the Workspace route before packaging this build.')
            route.write_text(template.replace('"hqbot-workspace"', f'"{scheme}"'))
        arch = mac_arch(args.arch)
        dd = BUILD / (('derived-local-v2' if args.local_v2 else 'derived') + '-' + arch)
        # No provisioned identifiers, user credentials or distribution signing.
        run('nice', '-n', '10', 'xcodebuild', '-project', project, '-scheme', 'HermesHQNative',
            *catalyst_settings(arch), '-configuration', 'Release',
            '-derivedDataPath', dd, '-onlyUsePackageVersionsFromResolvedFile',
            '-jobs', '6', '-quiet', 'CODE_SIGNING_ALLOWED=NO', 'COMPILER_INDEX_STORE_ENABLE=NO',
            'SWIFT_COMPILATION_MODE=incremental', 'SWIFT_OPTIMIZATION_LEVEL=-Onone',
            'DEBUG_INFORMATION_FORMAT=dwarf', 'HQ_APP_BUNDLE_ID=' + identity,
            'HQ_KEYCHAIN_SERVICE=' + identity, 'HQ_URL_SCHEME=' + scheme,
            'HQ_URL_NAME=' + identity, 'HQ_BUNDLE_DISPLAY_NAME=' + name,
            'build', cwd=src)
        product = dd / 'Build/Products/Release-maccatalyst/HQ.app'
        bundle = src / (name + '.app')
        run('/usr/bin/ditto', product, bundle)
        resources = bundle / 'Contents/Resources'
        shutil.copy2(src / 'LICENSE', resources / 'HQ-LICENSE.txt')
        declarations = json.loads((BASE / 'native/places.json').read_text())
        (resources / 'workspace-routes.json').write_text(json.dumps(declarations))
        entitlements = plistlib.loads((src / 'App/Identity/HermesHQ-native-mac.entitlements').read_bytes())
        local = src / 'Local.entitlements'
        local.write_bytes(plistlib.dumps({k:v for k,v in entitlements.items() if k.startswith('com.apple.security.')}))
        for framework in (bundle / 'Contents/Frameworks').glob('*.framework'):
            run('codesign', '-s', '-', '--force', '--timestamp=none', framework)
        run('codesign', '-s', '-', '--force', '--timestamp=none', '--entitlements', local, bundle)
        run('codesign', '--verify', '--deep', '--strict', bundle)
        dest = BUILD / ('x64' if arch == 'x64' else '') / bundle.name
        dest.parent.mkdir(exist_ok=True)
        if dest.exists():
            shutil.rmtree(dest)
        bundle.rename(dest)
        print('Built', dest)


if __name__ == '__main__':
    main()
