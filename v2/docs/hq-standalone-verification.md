# HQ 2 standalone Bots verification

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
