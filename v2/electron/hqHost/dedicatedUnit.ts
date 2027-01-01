import { isAbsolute } from 'node:path'

/** Print-only user service definitions. No shell, environment capture, passwords or OS registration. */
export function dedicatedUnit(platform: NodeJS.Platform, node: string, source: string) {
  if (![node, source].every(path => isAbsolute(path) && path === path.trim() && !/[\p{Cc}\p{Cf}]/u.test(path)))
    throw Error('Invalid service path')
  const args = [node, '--import', 'tsx', 'scripts/hq-service.ts', 'serve']
  if (platform === 'linux') {
    if ([node, source].some(path => /["'\\%$`]/.test(path))) throw Error('Unsupported service path')
    return `[Unit]
Description=HQ dedicated Bots
After=network.target

[Service]
Type=simple
WorkingDirectory=${source}
ExecStart=${args.map(arg => '"' + arg + '"').join(' ')}
Restart=on-failure
RestartSec=15
TimeoutStopSec=90
UMask=0077
NoNewPrivileges=yes
LimitCORE=0

[Install]
WantedBy=default.target
`
  }
  if (platform !== 'darwin') throw Error('Unsupported platform')
  const xml = (value: string) => '<string>' + value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;') + '</string>'
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key><string>com.hqbot.dedicated</string>
  <key>WorkingDirectory</key>${xml(source)}
  <key>ProgramArguments</key><array>${args.map(xml).join('')}</array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>ExitTimeOut</key><integer>90</integer>
  <key>Umask</key><integer>63</integer>
</dict>
</plist>
`
}
