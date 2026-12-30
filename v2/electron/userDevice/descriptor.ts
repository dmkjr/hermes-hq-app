// Adapted from Hermes Agent v1.1.0 (MIT), apps/desktop/electron/user-device/descriptor.ts.
// HQ changes: macOS only.
// What this Mac looks like to a remote agent: OS version, the bash `device.exec`
// runs, the start and temp folders, and whether cua-driver (computer use) is
// installed. Host facts arrive through `DescriptorHost` so tests need no real Mac.
import fs from 'node:fs'
import { readdir as readdirAsync, stat as statAsync } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { UserDeviceDescriptor } from '../../vendor/hermes/user-device'

export interface DescriptorHost {
  arch: string
  hostname: string
  username: string
  home: string
  tmpdir: string
  release: string
  appVersion: string
  /** `<hermes home>/tools`, where Hermes installs cua-driver. */
  hermesToolsDirs: string[]
  exists: (file: string) => boolean
  readdir: (dir: string) => string[]
  run?: (file: string, args: string[]) => string
  systemVersion?: () => string
  findOnPath: (command: string) => null | string
}

export interface AsyncDescriptorHost {
  arch: string
  hostname: string
  username: string
  home: string
  tmpdir: string
  release: string
  appVersion: string
  hermesToolsDirs: string[]
  exists: (file: string) => Promise<boolean>
  readdir: (dir: string) => Promise<string[]>
  systemVersion?: () => string
  findOnPath: (command: string) => Promise<null | string>
}

function electronSystemVersion(): string {
  const fn = (process as NodeJS.Process & { getSystemVersion?: () => string }).getSystemVersion
  if (typeof fn === 'function') {
    try {
      const value = fn.call(process).trim()
      if (value) return value
    } catch {
      /* Fall back to Darwin release below. */
    }
  }
  return ''
}

export function realDescriptorHost(
  partial: Pick<DescriptorHost, 'appVersion' | 'findOnPath' | 'hermesToolsDirs'>
): DescriptorHost {
  return {
    arch: process.arch,
    exists: file => {
      try {
        return fs.statSync(file).isFile()
      } catch {
        return false
      }
    },
    home: os.homedir(),
    hostname: os.hostname(),
    readdir: dir => fs.readdirSync(dir),
    release: os.release(),
    systemVersion: electronSystemVersion,
    run: () => electronSystemVersion(),
    tmpdir: os.tmpdir(),
    username: os.userInfo().username,
    ...partial
  }
}

export function realAsyncDescriptorHost(
  partial: Pick<AsyncDescriptorHost, 'appVersion' | 'findOnPath' | 'hermesToolsDirs'>
): AsyncDescriptorHost {
  return {
    arch: process.arch,
    exists: async file => {
      try {
        return (await statAsync(file)).isFile()
      } catch {
        return false
      }
    },
    home: os.homedir(),
    hostname: os.hostname(),
    readdir: dir => readdirAsync(dir),
    release: os.release(),
    systemVersion: electronSystemVersion,
    tmpdir: os.tmpdir(),
    username: os.userInfo().username,
    ...partial
  }
}

function macosVersion(host: Pick<DescriptorHost, 'release' | 'run' | 'systemVersion'>): string {
  if (host.systemVersion) {
    try {
      const v = host.systemVersion().trim()
      if (v) return `macOS ${v}`
    } catch {
      /* Fall through. */
    }
  }
  if (host.run) {
    try {
      const v = host.run('/usr/bin/sw_vers', ['-productVersion']).trim()
      if (v) return `macOS ${v}`
    } catch {
      /* Fall through. */
    }
  }
  return `macOS (Darwin ${host.release})`
}

/** Bash, never a bare `/bin/sh`: the backend's device scripts use `builtin`, `source` and arrays, which dash lacks. */
function deviceShell(host: DescriptorHost): null | string {
  return ['/bin/bash', '/usr/bin/bash'].find(host.exists) ?? host.findOnPath('bash')
}

async function deviceShellAsync(host: AsyncDescriptorHost): Promise<null | string> {
  for (const candidate of ['/bin/bash', '/usr/bin/bash']) {
    if (await host.exists(candidate)) return candidate
  }
  return host.findOnPath('bash')
}

/** Inside an install. The app bundle comes first: its signature holds the screen and input permissions. */
export const CUA_DRIVER_FILES = [path.join('CuaDriver.app', 'Contents', 'MacOS', 'cua-driver'), 'cua-driver']

/**
 * The newest PM install under a Hermes tools dir, else cua-driver on PATH. The pinned PM copy
 * wins, as it does for the backend's own driver (`resolve_cua_driver_cmd`): a stale driver left
 * on PATH (`~/.local/bin`) may predate the runtime contract the backend speaks.
 */
export function findCuaDriver(host: DescriptorHost): null | string {
  for (const root of host.hermesToolsDirs) {
    let entries: string[]

    try {
      entries = host.readdir(root)
    } catch {
      continue
    }

    const found = entries
      .filter(entry => entry.startsWith('cua-driver-'))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .flatMap(entry => CUA_DRIVER_FILES.map(name => path.join(root, entry, name)))
      .find(host.exists)

    if (found) {
      return found
    }
  }

  return host.findOnPath('cua-driver')
}

export async function findCuaDriverAsync(host: AsyncDescriptorHost): Promise<null | string> {
  for (const root of host.hermesToolsDirs) {
    let entries: string[]
    try {
      entries = await host.readdir(root)
    } catch {
      continue
    }
    const candidates = entries
      .filter(entry => entry.startsWith('cua-driver-'))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .flatMap(entry => CUA_DRIVER_FILES.map(name => path.join(root, entry, name)))
    for (const candidate of candidates) {
      if (await host.exists(candidate)) return candidate
    }
  }
  return host.findOnPath('cua-driver')
}

export interface DeviceFacts {
  descriptor: Omit<UserDeviceDescriptor, 'mode'>
  /** The spawnable shell, native path (null: commands cannot run). */
  shellExecutable: null | string
  /** The cua-driver commands run with: its dir is prepended to the exec PATH so `cua-driver` names it. */
  cuaDriver: null | string
}

export function detectDeviceFacts(host: DescriptorHost, deviceId: string): DeviceFacts {
  const shellExecutable = deviceShell(host)
  const cuaDriver = findCuaDriver(host)

  return {
    cuaDriver,
    descriptor: {
      app_version: host.appVersion,
      arch: host.arch,
      computer_use: cuaDriver !== null,
      cwd: host.home,
      device_id: deviceId,
      home: host.home,
      hostname: host.hostname,
      os: 'macos',
      os_version: macosVersion(host),
      shell: shellExecutable ?? 'bash (not installed)',
      shell_available: shellExecutable !== null,
      temp_dir: host.tmpdir,
      username: host.username
    },
    shellExecutable
  }
}

export async function detectDeviceFactsAsync(host: AsyncDescriptorHost, deviceId: string): Promise<DeviceFacts> {
  const [shellExecutable, cuaDriver] = await Promise.all([deviceShellAsync(host), findCuaDriverAsync(host)])
  return {
    cuaDriver,
    descriptor: {
      app_version: host.appVersion,
      arch: host.arch,
      computer_use: cuaDriver !== null,
      cwd: host.home,
      device_id: deviceId,
      home: host.home,
      hostname: host.hostname,
      os: 'macos',
      os_version: macosVersion(host),
      shell: shellExecutable ?? 'bash (not installed)',
      shell_available: shellExecutable !== null,
      temp_dir: host.tmpdir,
      username: host.username
    },
    shellExecutable
  }
}
