# HQ 2 standalone Bots verification

## January 1, 2027 · Import, connections and workflows

These checks used development builds based on `b4426f507` with the standalone changes, fictional services and disposable profiles. No release number was assigned.

- **Desktop on Apple silicon, macOS 26.4.1.** The app build, TypeScript, PR checks, beta fixtures, 117 design rules and release note validation passed. The unit suite passed 4,565 tests with 32 skipped. All 42 HQ Playwright tests passed together, including the MCP setup rerun, Hermes import, projects, pairing, tasks and Tiles after restart. The unit test skips include optional add-ons, platform dependencies and live account tests.
- **Native.** The app assembled with all 251 patches. Each simulator passed 27 focused tests, 92 placement and navigation tests, 66 related regression tests and 53 large text and contrast checks across the native runs. After the [Slack reply with Notion](hq-workflows.md#a-reviewed-slack-reply-with-notion) template changed, the iPhone 16 and iPad mini A17 Pro on iOS 26.5 each passed all seven cases covering workflows, direct sign-in and connectors.
- **Native rerun.** The More walkthrough failure reproduced on both devices. The fictional gateway now returns the same connector list over RPC and HTTP. The walkthrough searches for Calendar and checks the exact Bot server and Composio labels and button sizes, Back, the saved search and Gmail. Both devices passed those checks and Team chat eligibility. The final iPhone 16 run passed 314 tests with one opt-in pairing test skipped. The iPad mini run passed 20 affected tests. Unrelated walkthroughs were excluded.
- **Message handling.** The [messaging tests](../tests/hq-channels.test.ts) simulate an authorized Slack mention, a reviewed Notion lookup, a second Bot drafting the answer and approval to send to the original thread. They check duplicate events, replay after a restart, removal of access and revocation before delivery. No message went to a real workspace.
- **Desktop reruns.** The MCP setup test reproduced a focus failure and a search field consuming Escape. HQ now presents the confirmation in the window that requested it, even if focus moves. The test clears search before closing the dialog. The isolated rerun passed. An unrelated unread-list assertion failed during the broader design run and passed alone. Both interrupted tests also passed alone. The full Playwright parts of `npm run check` and `npm run check:design` did not finish.
- **Before release.** Repeat the [release checks](hq-host.md#release-checks-for-standalone-bots) with dedicated test accounts and signed builds. Verify Slack app setup and thread delivery, real OAuth grants and revocation, a WhatsApp HTTPS callback, a phone approval over cellular, and a scheduled run on a separate always-on computer. Windows, Intel Mac, a Linux service installation, physical iPhone and iPad, and manual VoiceOver use still need verification for this change.

## Earlier standalone release checks

These checks used isolated worker builds and fictional data. The checks ran across successive revisions of this change. No single signed release candidate has completed the [release checks](hq-host.md#release-checks-for-standalone-bots).

| Area | Result |
| --- | --- |
| Desktop | TypeScript and build passed. The full unit run passed 4,440 tests with 32 skipped and zero failures. The 12 PR checks, 117 design rules and beta publication fixtures passed. |
| Desktop interaction | Focused Playwright runs covered first setup, provider consent, permissions, files, memory, skills, chats, projects, tasks, phone pairing, usage limits, backup and restore. The last run passed 13 checks covering placement, messages during a reply, setup, password handling, backup search and phones. The full Playwright and visual matrix was not run. |
| iPhone 16 and iPad mini A17 Pro, iOS 26.5 | The final set passed 86 checks on each simulator, including provider disclosure, remote trust, alerts, account permissions, spending and Settings and More search. |
| Packaging | Both Mac architectures passed ad hoc signature, architecture and shortcut verification. Both unsigned Windows packages passed executable and speech module architecture checks. No installation, upgrade, public upload or real device test took place. |

## Failures and reruns

- The first 334-test mobile run on each simulator found a missing translation in Bot permissions. It also found an iPad transition timeout in the chat command test. The corrected translation passed on both simulators. The command test passed alone on iPad. The entire 334-test selections were not repeated.
- The photo check reproduced an icon in place of the image, then a one-pixel discrepancy. The revised decoder passed alone and in the phone suite. The chat test reproduced a permission sentence mistaken for a send status. Shorter model picker text passed the unchanged test.
- Backup fixture setup and release note length failures passed on rerun after correcting the fixture and shortening the note. Phone approval fixtures now exercise the additional Mac confirmation.
- The widget cleanup failure reproduced alone, then passed after checking removal on startup. A delayed task update passed alone and again in the widget suite with an extra startup check.
- A Kanban fixture used an option unavailable in the system Python. It passed with Python 3.13 and then on the system interpreter after limiting the Windows cleanup option to Windows. The sandbox check failed with the user-installed Python selected by a temporary PATH. It passed alone with the system toolchain and in the full run. No extra access to home folders was granted.

## Remaining validation

Check physical push delivery, cellular connections through a provisioned [relay](../relay/README.md), actual provider retention, Mac account permissions, startup at OS login and signed clean installs and upgrades. The local email and Drive connectors are limited to reads through Apple Mail and Drive for desktop. Other Composio connections still need a configured project.
