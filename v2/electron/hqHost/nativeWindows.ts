import { execFile } from 'node:child_process'
import { win32 } from 'node:path'
import { promisify } from 'node:util'
import { BrowserWindow, dialog, screen } from 'electron'
import { say } from '../dialogText'
import { titles, type DesktopControls } from './controls'
import { visible } from './policy'

const execute = promisify(execFile)
const mac = new Map([['Finder', 'com.apple.finder'], ['Preview', 'com.apple.Preview'], ['TextEdit', 'com.apple.TextEdit']])
const windows = new Map([['Notepad', 'notepad'], ['Paint', 'mspaint']])

// System Events acts on a window of a running app. No launch, keyboard, global mouse, clipboard or window contents.
const arrangeMac = String.raw`
on run argv
  set bundleID to item 1 of argv
  set op to item 2 of argv
  tell application "System Events"
    set matchesForApp to application processes whose bundle identifier is bundleID
    if (count of matchesForApp) is not 1 then return "unavailable"
    tell item 1 of matchesForApp
      if not (exists window 1) then return "unavailable"
      tell window 1
        if subrole is not "AXStandardWindow" then return "unavailable"
        if op is "minimize" then
          set value of attribute "AXMinimized" to true
        else
          set value of attribute "AXMinimized" to false
          if op is "left" or op is "right" then
            set position to {item 3 of argv as integer, item 4 of argv as integer}
            set size to {item 5 of argv as integer, item 6 of argv as integer}
          end if
        end if
      end tell
      if op is "show" then set frontmost to true
    end tell
  end tell
  return "done"
end run
`

const arrangeWindows = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
$apps = @(Get-Process -Name $env:HQ_WINDOW_APP | Where-Object { $_.MainWindowHandle -ne 0 })
if ($apps.Count -ne 1) { exit 1 }
$window = [System.Windows.Automation.AutomationElement]::FromHandle($apps[0].MainWindowHandle)
$state = $window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern)
if ($state.Current.IsModal) { exit 1 }
if ($env:HQ_WINDOW_STEP -eq 'minimize') {
  $state.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Minimized)
} else {
  $state.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal)
  if ($env:HQ_WINDOW_STEP -eq 'show') {
    $window.SetFocus()
  } else {
    $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
    $width = [Math]::Floor($area.Width / 2)
    $left = $area.Left
    if ($env:HQ_WINDOW_STEP -eq 'right') { $left += $width }
    $move = $window.GetCurrentPattern([System.Windows.Automation.TransformPattern]::Pattern)
    $move.Move($left, $area.Top)
    $move.Resize($width, $area.Height)
  }
}
'done'
`

export function nativeWindows(platform: NodeJS.Platform, readOnly: () => boolean,
  owns: (web: Electron.WebContents) => boolean): DesktopControls['windows'] {
  const allowed = platform === 'darwin' ? mac : platform === 'win32' ? windows : undefined
  if (!allowed) return
  return {
    apps: [...allowed.keys()],
    async act(name, app, action, signal) {
      const owner = BrowserWindow.getFocusedWindow()
      const target = allowed.get(app)
      if (!owner?.isVisible() || !owns(owner.webContents) || !target || signal.aborted || readOnly()) return false
      const { response } = await dialog.showMessageBox(owner, {
        type: 'warning', message: say(titles[action]), detail: visible(name) + '\n' + app,
        buttons: [say('Cancel'), say('Allow once')], defaultId: 0, cancelId: 0, noLink: true, signal,
      })
      if (response !== 1 || signal.aborted || owner.isDestroyed() || !owner.isFocused() || readOnly()) return false
      const options = { signal, timeout: 12_000, maxBuffer: 4096, windowsHide: true }
      if (platform === 'darwin') {
        const { x, y, width, height } = screen.getPrimaryDisplay().workArea
        const half = Math.floor(width / 2)
        const bounds = [action === 'right' ? x + half : x, y, half, height].map(String)
        const result = await execute('/usr/bin/osascript', ['-e', arrangeMac, target, action, ...bounds], options)
        return result.stdout.trim() === 'done'
      }
      const file = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const result = await execute(file, ['-NoProfile', '-NonInteractive', '-Command', arrangeWindows], {
        ...options, env: { SystemRoot: process.env.SystemRoot, HQ_WINDOW_APP: target, HQ_WINDOW_STEP: action },
      })
      return result.stdout.trim() === 'done'
    },
  }
}
