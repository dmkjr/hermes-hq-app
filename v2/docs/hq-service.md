# Keep HQ Bots running while your laptop is off

Choose **one** computer to run your Bots. It must stay powered, awake and connected to its models. An iPhone or iPad can chat, answer requests and manage Jobs while the laptop is shut. The service and the desktop app have separate data. There is no live sync between them or desktop client for the dedicated service.

## Dedicated Mac with the desktop app

Use this route if you need signed-in desktop apps, native app permissions or a window on that Mac.

1. On the dedicated Mac, open HQ and choose **Run Bots on this Mac**. Create a Bot or restore an encrypted backup before adding any Bots.
2. In **Settings → General**, turn on **Start HQ at login** and confirm. Check the status below it. Check macOS Login Items if blocked. Keep the account logged in and prevent idle system sleep on power. Lock the screen when unattended. Display sleep is fine.
3. In **Settings → Phones → Add a Phone**, scan the code from **Use Bots from a Mac or server** on your iPhone or iPad. Allow only a matching number on the Mac. Use Tailscale on both devices for access away from home, or use **Connect away from home** if the build offers it. Follow the [relay verification steps](../relay/README.md#verify-and-revoke).
4. Close the last window. Test a chat and a job. Quit HQ to stop work and reopen it to restart. Login startup resumes after sign-in, including after a reboot. Turning startup off leaves the current session running.

## Dedicated service on macOS or Linux

This source distribution runs under Node 24 without Electron, a window or a model on the laptop. Use a dedicated unprivileged OS account with its own private local home, no administrator privileges, no unrelated secrets and an encrypted volume. Do not run as root. Use a trusted copy of HQ and its locked dependencies on the target architecture. Keep the source and Node binary in stable locations outside the Bot folders. From the **v2** directory of the source on that computer, prepare the runtime once.

```sh
node --version
npm ci --include=dev --ignore-scripts
node --import tsx scripts/hq-service.ts help
```

Keep the development dependencies because the service uses tsx. No Electron build is needed. In the examples below run commands from the same v2 directory as the same user. Use a private terminal or an interactive SSH session without session recording. Never pass a provider key, backup password or pairing code as an argument or environment variable.

### Create or transfer Bots

For a new set of Bots, substitute a model ID in the provider’s model list and a name. Choose **one** command.

```sh
node --import tsx scripts/hq-service.ts init openai MODEL_ID Garden
node --import tsx scripts/hq-service.ts init ollama MODEL_ID Garden
```

The supported starting providers are openai, anthropic, openrouter, ollama and lmstudio. Review the data sharing and cost notice before typing **yes**. Cloud providers prompt for a key with echo disabled. The local choices need a running model server with a downloaded model on this computer. Setup checks the model list, creates a Bot with **Ask first** and exits. It sends no chat and registers no startup item. To change keys later, use **More → Settings → Providers** on a paired device.

To move an existing set instead, use **Settings → Backup & recovery → Back up Bots** on the original desktop, or the running service’s backup command below. To transfer only one Bot, choose its name under **Include in backup** on the desktop. Its chats, managed folder, per-Bot spending history, limits and paused schedules travel. Recheck prices and shared spending on the destination. Shared boards, team membership and permissions stay on the original computer. Pause existing jobs first, let active work finish and avoid edits during transfer. Use an unused file on a local volume and a unique password of 12–4,096 characters. Keep the password separate. Transfer only the encrypted archive over a private channel such as SFTP. Restore to an empty dedicated account.

```sh
node --import tsx scripts/hq-service.ts restore "$HOME/garden.hqbots"
```

Check the counts, especially skipped private files and custom folders. Review [what travels](hq-host.md#backup-and-recovery). To move back, choose **Restore Bots** during desktop setup on a clean profile. Restores reset access to Ask first, leave jobs paused, cancel queued work and omit keys, paired devices, app grants, skills and custom folder contents. Review any imported instructions and files. Reconnect providers and apps, replace unsupported model choices, pair each device again and verify chats, files, limits and time zones. Keep the original until verified. Resume each job on **one** computer only. Changes on separate copies will diverge.

### Start and pair

Run the foreground service. Leave it running and open a second terminal for controls. If you want supervised startup, stop the foreground service with Control-C before enabling a user unit below.

```sh
node --import tsx scripts/hq-service.ts serve
```

```sh
node --import tsx scripts/hq-service.ts status
node --import tsx scripts/hq-service.ts pair
```

1. For phone access, join the computer and each of your own devices to the same private Tailscale network. Limit its access rules and firewall to your devices on TCP 18931. Use the regular system network interface (tailscale0 on Linux or utun on Mac). Userspace networking alone is insufficient. Never forward the port or add a public reverse proxy.
2. Start **pair** only when ready. It prints a private code to the interactive terminal for up to ten minutes. In HQ on iPhone or iPad choose **Use Bots from a Mac or server → Paste** on Welcome. With an existing account use the gateway card in **More → Settings**, then choose **Bots from a Mac or server → Paste**. Paste directly using a private clipboard. Clear the clipboard and terminal scrollback afterward.
3. Enter the six digits from your own device in the requesting terminal. A wrong number or empty answer denies pairing. Control-C cancels a pending request. Each device gets a separate signed pairing and can issue requests and approve work. Keep the device ID printed after pairing so you can revoke that device later. Re-pairing while phone access is off re-enables **all** retained devices on successful sign-in. Revoke any lost device first.
4. Check the gateway card in **More → Settings** for the connected system. Send a harmless chat, open **More → Jobs**, schedule a test and verify one reply with the laptop off. Try again on cellular with Tailscale enabled. A job requiring permission can wait for your response or time out. The service never approves on your behalf.

Phone access starts off. HQ binds only the selected private IPv4 address during pairing or while paired access is enabled. It rejects other peers before the existing pinned TLS 1.3 and signed device handshake. No relay or public fallback is used. A missing or ambiguous interface leaves phone access unavailable. Schedules can continue independently. Keep the computer’s Tailscale address stable. If it changes, run **pair** again.

### Supervise and restart

The **unit** command only prints a user service definition with absolute paths for this installation. Review the file before registering it. Do not install both desktop login startup and a service for the same work. Inspect **status** for replies and upcoming work before stopping or restarting. A stop interrupts active replies. HQ saves progress and marks interrupted jobs. Missed scheduled work runs once on return. Check the history before retrying a side effect.

**Linux with systemd**. Run these commands in a session with a user service manager.

```sh
mkdir -p "$HOME/.config/systemd/user"
node --import tsx scripts/hq-service.ts unit > "$HOME/.config/systemd/user/hq-bots.service"
cat "$HOME/.config/systemd/user/hq-bots.service"
systemctl --user daemon-reload
systemctl --user enable --now hq-bots.service
systemctl --user status hq-bots.service
```

For boot and logout independence, have the administrator enable lingering for this specific user with `loginctl enable-linger USERNAME` and verify with `loginctl show-user USERNAME -p Linger`. Check that the home volume and Tailscale are available at boot. A desktop session is unnecessary. Use `systemctl --user restart hq-bots.service` to restart, `systemctl --user stop hq-bots.service` to pause until next startup, and `systemctl --user disable --now hq-bots.service` to stop and unregister startup. Remove the unit file and reload the user manager when retiring it. Revert lingering only if nothing else relies on it.

**Mac with launchd**. Use the dedicated user’s logged-in session. A LaunchAgent starts at login. Login is required after a power loss or restart. FileVault may also need an unlock. Prevent automatic system sleep while on power. Do not enable automatic login to bypass an unlock.

```sh
mkdir -p "$HOME/Library/LaunchAgents"
file="$HOME/Library/LaunchAgents/com.hqbot.dedicated.plist"
node --import tsx scripts/hq-service.ts unit > "$file"
plutil -lint "$file"
cat "$file"
launchctl bootstrap "gui/$(id -u)" "$file"
launchctl print "gui/$(id -u)/com.hqbot.dedicated"
```

To stop, use `launchctl bootout "gui/$(id -u)" "$file"`. Repeat bootstrap to restart. After bootout, move the plist out of LaunchAgents to disable future starts. For either system, check **status** after a restart and after signing out and back in. Confirm the same paired device reconnects and one scheduled run occurs. Back up before upgrades, stop the service, update the source and locked dependencies, regenerate the unit if paths changed, then start and verify again.

### Operations and recovery

```sh
node --import tsx scripts/hq-service.ts status
node --import tsx scripts/hq-service.ts phones-off
node --import tsx scripts/hq-service.ts remove DEVICE_ID
node --import tsx scripts/hq-service.ts phones-on
node --import tsx scripts/hq-service.ts backup "$HOME/garden.hqbots"
```

- **status** reads the running service without testing providers or sending a message. It reports the platform, Bot and reply counts, how many default models need a provider saved, the scheduler state, total and active jobs, jobs whose last run failed or was interrupted, and the next wake time in Unix milliseconds. It lists device IDs, type, pairing time, connection and last-seen time. A saved key does not prove the model is available.
- **network** reports whether there is one usable Tailscale address. **access** is off, starting, listening or retrying. A retrying listener gives exit status 2. Check Tailscale, permissions and port conflicts. A stopped or inaccessible service gives exit status 1. Check the user manager and run **serve** in a private terminal after stopping the managed instance. Never remove a lock file to start a second copy.
- **phones-off** disconnects all devices and retains registrations. Schedules and work already sent continue. **remove** revokes one device and disconnects it immediately. A device that was away may keep local copies. **phones-on** allows saved devices again. If a revocation cannot be saved, stop the service and fix storage before restarting.
- **backup** writes the same password-protected archive as desktop and refuses to overwrite. It needs temporary space for a database copy and a destination with hard link support. Keep provider keys and credentials separate. Never send someone the service directory, a diagnostic dump of it or a pairing code.
- Data lives in **~/.hq-dedicated**. The private device key, account, provider records and certificate stay under **hq-host**. The random local key protects individual encrypted records. A user with the whole folder can read those records, the chat database and Bot files. Use disk encryption and restrict access to this account. Management uses an owner-only Unix socket and a fresh random credential each start. Corrupt or lost keys are never silently replaced. Restore an encrypted archive into a fresh account if needed.
- The dedicated service excludes desktop sign-ins, shell commands, file tools outside the Bot’s folder, native Mac app integrations, image resizing and Full access. Older clients can still call the computer a Mac. Update HQ on the device for the dedicated pairing instructions. The Windows and Linux desktop apps can export and restore data, but do not themselves accept phone connections.
