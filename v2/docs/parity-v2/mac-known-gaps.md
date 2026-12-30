# Five Mac checks after the 2.0.16 beta

These changes target HQ Bot for Mac. The published 2.0.16 build predates them. The [Mac verification record](mac-verification.md) covers the wider v1 comparison.

| From chat | What to check |
| --- | --- |
| Settings → Models & providers → Custom endpoints, 3 clicks | Open a saved endpoint, choose Make default and confirm. Clear its key or remove the provider in a separate review. |
| Settings → Notifications → Notify when closed → Enable push, 4 clicks | An eligible signed build asks for system permission only after review. Confirm a private reply, mute the Bot, then disable push. The one switch covers every signed-in Hermes gateway and lists the state of each. |
| Current chat, 0 extra clicks, or select another Bot, 1 click | Reopen a model change, failed tool, task receipt, list proposal and order quote. |
| Shortcuts → Run, 1 click after setup | Run each [replacement for a saved v1 action](mac-shortcuts.md) on a fictional Bot. |
| More → Tasks, 2 clicks, or a Tasks pin, 1 click | Set a timed repeat, complete it across a clock change and compare the next occurrence and reminder. |

The collapsed sidebar adds one click to Settings. Search can open Custom endpoints, Notifications or Tasks directly. No destination moved.

## What works with an older gateway

- **Custom providers.** A blank field keeps the key. Removing it requires an explicit choice. A gateway that retains a separate key on the current model requires switching defaults before clearing it. Changing the URL requires a new endpoint. Deleting the active provider also clears its model route. Removing a saved key does not revoke it with the provider.
- **History.** The Mac recovers missing details from the matching stored conversation on resume or through authenticated history. It respects explicit redactions. Four facts are unavailable when a gateway supplies only the older compact rows and no stored history. An unconfirmed order retains its amount and two disabled controls. A task decision must still match the current proposal.
- **Repeats.** The editor records the selected calendar, due time and revision for timed repeats. Add Task in Shortcuts captures the running Mac’s time zone and the exact occurrence selected in a repeated hour. The Mac corrects verified older-client completions on read, including reminders. It leaves explicit reschedules, conflicting offsets and date-only entries alone. Set the due date and time again in the intended time zone to establish the calendar for an older schedule.
- **Notifications.** Local alerts remain available with HQ running. Closed-app alerts need a signed Mac build and a compatible gateway. Task reminders use their existing local schedule.
- **Shortcuts.** Keep the original v1 workflow. Replace Open Bot with Open Bot Chat and Send a Memo to Bot with Record Voice Memo in a duplicate. Reselect the gateway and Bot. A v1 identifier alone cannot establish which v2 account owns a Bot.

## Gateway compatibility

These are source patches for separate components. Installing the Mac app leaves the gateway unchanged. Apply each needed patch with `git apply --check` followed by `git apply` from the matching source root in a disposable checkout. Verify before deploying it through that component’s release process.

| Source checked | Patch | When it is needed |
| --- | --- | --- |
| Hermes `3158e0779a` | [Provider key](../../native/hermes-provider-key.patch) | Clear the active model’s matching key and the endpoint’s key together. The gateway preserves independent references. |
| Hermes `3158e0779a` | [Compact history](../../native/hermes-compact-history.patch) | Supply the missing public fields even when no stored snapshot is available. |
| Hermes HQ push add-on 0.9.115 | [Recurrence](../../native/hermes-hq-recurrence.patch) and [task API](../../native/hermes-hq-task-api.patch) | Apply both together. Accept custom intervals and a verified calendar on create and edit, then persist the next occurrence in that calendar. |
| Hermes HQ push add-on at `26db15d` | [Mac push](../../native/hermes-hq-mac-push.patch) | Deliver sealed Mac alerts to a configured topic. The existing v1 topic stays separate. |
| Same add-on | [Draft and action cards](../../native/hermes-hq-rich-cards.patch) | Remind bots in HQ chats how to find enabled draft and action tools. A draft lets the user review the message. Delivery and file uploads still require a connected service with the appropriate access. |

After applying the card patch, run `python -m pytest -q test_show_cards.py test_drafts.py` in the add-on directory. On iPhone and iPad, run `npm run test:ios-regressions -- CardDiscoveryTests DraftCardsTests PushRegistrarTests`. With notifications off, a writable gateway should receive card acknowledgements without a device token. On Mac, `tests/result-cards.spec.ts` checks the same acknowledgements when the user opens a chat with result cards enabled.

In a Hermes chat, type `/cards` or open **Bot Info** to inspect the five card groups. On iPhone and iPad, **Chat Actions → Check Rich Cards** opens the same check. **Fix cards** retries missing acknowledgements and leaves disabled tools off. **Prepare a draft request** fills an empty composer for review. It never replays an earlier turn automatically.

The add-on patch adds optional Slack draft fields. Use `delivery: "read_only"` for a connection that cannot post or `"needs_access"` when a posting tool needs authorization. Both limit the draft to manual sharing. A `file_name` is a display hint only. The person chooses the file on the device and checks the destination in the receiving app. Existing gateways can still return a draft without those fields. A successful card check does not verify posting or upload permissions.

For an offline Debug simulator fixture, launch with `-HQDemoChat 2 -HQDemoAutoOpen YES -HQDemoCardRecovery YES`. Add `-HQDemoReviewDraft YES` for the share review or `-HQDemoCheckCards YES` for the missing acknowledgement. The fixture uses no external accounts.

For push, set `HQ_MAC_PUSH_PROFILE` at signing time to a current Mac Developer ID profile for `com.hqbot.preview2.mac` granting [Apple’s production push entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.developer.aps-environment). The Workspace helper’s profile cannot grant it to the outer app. The gateway must support sealed alerts and direct APNs delivery or a private relay configured for that topic. Enable `HERMES_HQ_MAC_PUSH_TOPICS=com.hqbot.preview2.mac` there. The default public relay is excluded. Keep the signing profile and delivery credentials outside source control.

## Repeat the isolated checks

Use disposable homes, the pinned software sources, Node 24 and the Mac toolchain. Set `HERMES_SOURCE` to the test source root and `PUSH_SOURCE` to the add-on directory containing `push.py`. The scripts patch temporary copies only. The mock transport captures the push payload locally.

```sh
python="$HERMES_SOURCE/venv/bin/python"
"$python" -IB tests/mac-provider-gateway.py "$HERMES_SOURCE"
"$python" -IB tests/mac-push-signing.py
"$python" -IB tests/task-calendar-gateway.py "$PUSH_SOURCE"
packet=$(mktemp)
"$python" -IB tests/mac-push-gateway.py "$PUSH_SOURCE" > "$packet"
HQ_MAC_PUSH_PACKET="$packet" npm run check
npm run check:design
npm run test:isolated -- --history
"$python" -IB tests/mac-compact-gateway.py "$HERMES_SOURCE" --report "$packet.csv"
```

The native and Electron fixtures exercise simulated notification taps and the two replacement actions. Actual delivery to a quit app, saved-workflow resolution by macOS, Siri, system authentication and microphone consent still need an isolated signed installation with the matching capabilities.
