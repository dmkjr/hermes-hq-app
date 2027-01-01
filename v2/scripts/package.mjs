import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses'
import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { installShare, shareDocument } from './build-mac-share.mjs'
import { installWidgets } from './build-mac-widgets.mjs'
import { buildAccess } from './build-mac-access.mjs'
import { macArch, macTarget } from './mac-arch.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))

// plist@5.x (required to remediate GHSA-rwwr-mcmf-whxp) is ESM-only with named
// exports, while @electron/packager & @electron/osx-sign use default imports.
let plistHookRegistered = false
export function registerPlistCompatHook() {
  if (plistHookRegistered) return
  plistHookRegistered = true
  registerHooks({
    load(url, context, nextLoad) {
      const res = nextLoad(url, context)
      if (/\/node_modules\/plist\/dist\/index\.js$/.test(url) && res.source) {
        const src = typeof res.source === 'string' ? res.source : Buffer.from(res.source).toString('utf8')
        if (!src.includes('export default')) {
          return {
            ...res,
            source: [
              'import { parse } from "./parse.js";',
              'import { parseOpenStep } from "./parse-openstep.js";',
              'import { parseBinary } from "./parse-binary.js";',
              'import { build } from "./build.js";',
              'import { buildBinary } from "./build-binary.js";',
              'export { parse, parseOpenStep, parseBinary, build, buildBinary };',
              'export default { parse, parseOpenStep, parseBinary, build, buildBinary };',
            ].join('\n'),
          }
        }
      }
      return res
    },
  })
}

export function fuseConfig({ allowInspect = false } = {}) {
  return {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: false,
    strictlyRequireAllFuses: true,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: Boolean(allowInspect),
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
    // The desktop loads its modules from app.asar via file: and keeps drafts
    // under that origin. Restrict file requests to the bundled renderer.
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: true,
    [FuseV1Options.WasmTrapHandlers]: true,
  }
}

export function entitlementsForFile(filePath, rootDir = root) {
  const dir = join(rootDir, 'assets/entitlements')
  const normalized = String(filePath).replaceAll('\\', '/')
  if (/\.app\/Contents\/Frameworks\/[^/]*Helper[^/]*\.app(?:\/|$)/.test(normalized)) {
    return { entitlements: join(dir, 'mac-helper.plist'), hardenedRuntime: true }
  }
  if (/\.app\/Contents\/(?!MacOS\/[^/]+$)/.test(normalized)) {
    return { entitlements: join(dir, 'mac-native-helper.plist'), hardenedRuntime: true }
  }
  return { entitlements: join(dir, 'mac-app.plist'), hardenedRuntime: true }
}

async function main() {
  const arch = macArch()
  const target = macTarget(arch)
  registerPlistCompatHook()
  const { packager } = await import('@electron/packager')
  const json = async (file) => JSON.parse(await readFile(join(root, file), 'utf8'))
  const pkg = await json('package.json')
  const privateInput = process.argv.includes('--private-input')
  const betaInput = process.argv.includes('--beta-input')
  const signingInput = privateInput || betaInput
  if (signingInput && (process.argv.includes('--mac-preview') || (privateInput && betaInput) || pkg.hqMacBeta !== betaInput ||
      pkg.previewBundleId !== 'com.hqbot.preview2.mac' || pkg.productName !== 'HQ 2 Preview'))
    throw Error('The signing input must match the staged preview channel.')
  const preview = process.argv.includes('--mac-preview') || signingInput
  const allowInspect = process.argv.includes('--allow-inspect')
  const localV2 = process.argv.includes('--local-v2')
  if (localV2) {
    if (preview || !process.argv.includes('--workspace')) throw Error('Use npm run package:local-v2.')
    pkg.name = 'hq-bot-local-v2'
    pkg.productName = 'HQ Bot 2 Local'
    pkg.version = (await json('scripts/beta.json')).version
  }
  const signer = signingInput ? undefined : process.env.HQ_PREVIEW_SIGNING_SHA1
  if (allowInspect && (preview || signer || pkg.hqMacBeta === true || process.env.HQ_RELEASE_CHANNEL === 'beta')) {
    throw new Error('--allow-inspect is only allowed on unsigned local non-preview builds.')
  }
  if (preview && !signingInput && (!signer || pkg.productName !== 'HQ 2 Preview' || !pkg.previewBundleId)) {
    throw new Error('Use scripts/mac-preview.py to stage an isolated, signed Mac preview.')
  }
  const { version: electronVersion } = await json('node_modules/electron/package.json')
  if (process.platform !== 'darwin') throw new Error('Create the macOS app bundle on a Mac.')
  if (process.argv.includes('--build-workspace')) {
    execFileSync('python3', ['scripts/workspace.py', '--arch', arch, ...(localV2 ? ['--local-v2'] : [])],
      { cwd: root, stdio: 'inherit' })
  }
  const temp = await mkdtemp(join(tmpdir(), 'hq-bot-pack-'))
  const appDir = join(temp, 'app')
  const bundleID = preview ? pkg.previewBundleId : localV2 ? 'com.hqbot.local2.mac' : 'com.hqbot.desktop'
  const isolated = !preview && process.argv.includes('--isolated')
  const out = isolated ? await mkdtemp(join(tmpdir(), 'hq-bot-check-')) : resolve(root, 'release')
  async function createIcon() {
    const theme = await readFile(join(root, 'assets/hq-bot.svg'))
    const set = join(temp, 'HQ Bot.iconset')
    await mkdir(set)
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const png = new Resvg(theme, { fitTo: { mode: 'width', value: size * scale } }).render().asPng()
        await writeFile(join(set, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`), png)
      }
    }
    const icon = join(temp, 'HQ Bot.icns')
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', set, '-o', icon])
    return icon
  }
  async function licenses() {
    const items = [await readFile(join(root, 'THIRD_PARTY.md'), 'utf8'),
      await readFile(join(root, 'src/fonts/LICENSE.txt'), 'utf8'),
      await readFile(join(root, 'src/fonts/families/OFL.txt'), 'utf8'),
      await readFile(join(root, 'src/components/terminal/fonts/LICENSE.txt'), 'utf8')]
    for (const dir of ['src/hq', 'vendor/hermes']) {
      items.push(dir + '\n' + (await readFile(join(root, dir, 'LICENSE'), 'utf8')))
    }
    const rfb = join(root, 'node_modules/@novnc/novnc')
    const docs = join(rfb, 'docs')
    items.push('noVNC · unmodified source in novnc-source')
    for (const file of (await readdir(docs)).filter((f) => f.startsWith('LICENSE.')))
      items.push(await readFile(join(docs, file), 'utf8'))
    await cp(rfb, join(appDir, 'novnc-source'), { recursive: true })
    const { packages } = await json('package-lock.json')
    for (const [dir, info] of Object.entries(packages)) {
      if (!dir || info.dev) continue
      const files = await readdir(join(root, dir)).catch(() => [])
      const license = files.find((f) => /^(licen[cs]e|copying)(?:\.|$)/i.test(f))
      const text = license ? await readFile(join(root, dir, license), 'utf8') : info.license
      items.push(dir.replace(/^node_modules\//, '') + ' ' + info.version + '\n' + text)
    }
    await writeFile(join(appDir, 'THIRD-PARTY-NOTICES.txt'), items.join('\n\n-----------\n\n'))
  }
  try {
    const { name, productName, version, description, main } = pkg
    await mkdir(appDir)
    await cp(join(root, 'dist'), join(appDir, 'dist'), { recursive: true })
    await writeFile(
      join(appDir, 'package.json'),
      JSON.stringify({ name, productName, version, description, main }),
    )
    await licenses()
    const icon = await createIcon()
    // Keep the executable outside the ASAR so the system can verify and launch
    // it without a temporary extraction. The bundle signing pass signs it too.
    const unlock = join(temp, 'HQTerminalUnlock')
    execFileSync('/usr/bin/xcrun', ['swiftc', '-target', target, '-O', join(root, 'electron/TerminalUnlock.swift'), '-o', unlock])
    const words = join(temp, 'HQLiveWords')
    execFileSync('/usr/bin/xcrun', ['swiftc', '-target', target, '-O', join(root, 'electron/LiveWords.swift'), '-o', words])
    const maps = join(temp, 'HQMapPicture')
    execFileSync('/usr/bin/xcrun', ['swiftc', '-target', target, '-O', join(root, 'electron/MapPicture.swift'), '-o', maps])
    const access = join(temp, 'HQMacAccess.node')
    const actions = buildAccess(access, bundleID, arch)
    const reminders = join(temp, 'HQReminders.node')
    execFileSync('/usr/bin/xcrun', ['clang', '-target', target, '-O2', '-fobjc-arc', '-fblocks', '-bundle', '-undefined', 'dynamic_lookup',
      '-I' + resolve(process.execPath, '../../include/node'), '-framework', 'Foundation', '-framework', 'UserNotifications',
      '-framework', 'AppKit', '-framework', 'Security', join(root, 'electron/MacReminders.m'), '-o', reminders])
    const [folder] = await packager({
      dir: appDir,
      tmpdir: temp, // Concurrent packages must never clean each other’s signing directory.
      out,
      overwrite: true,
      platform: 'darwin',
      arch,
      electronVersion,
      name: productName,
      executableName: productName,
      appBundleId: bundleID,
      asarIntegrityDigest: true,
      afterCopyExtraResources: [
        async ({ buildPath }) => {
          await flipFuses(join(buildPath, productName + '.app'), fuseConfig({ allowInspect }))
        },
      ],
      osxSign: preview && !signingInput
        ? {
            identity: signer,
            continueOnError: false,
            preAutoEntitlements: false,
            preEmbedProvisioningProfile: false,
            optionsForFile: (filePath) => entitlementsForFile(filePath, root),
          }
        : undefined,
      appCategoryType: 'public.app-category.productivity',
      icon,
      extraResource: [unlock, reminders, words, maps, access, actions, join(root, 'assets/HermesHQScreenSetup.zip')],
      asar: { unpack: '**/tile-tools.cjs' },
      prune: false,
      darwinDarkModeSupport: true,
      extendInfo: {
        ...shareDocument(bundleID),
        // A chat suggested by Siri opens in HQ.
        NSUserActivityTypes: ['INSendMessageIntent'],
        CFBundleURLTypes: [{ CFBundleURLName: bundleID + '.connect', CFBundleURLSchemes: ['hermes'] }],
        NSAppleEventsUsageDescription: 'Read the Gmail inbox you select in Mail for a Bot, open a draft for review or control Music with your Device Access choices.',
        NSContactsUsageDescription: 'Look up contacts for Bots using only the fields enabled in Device Access.',
        NSLocationUsageDescription: 'Share this Mac’s location with Bots at the precision chosen in Device Access.',
        NSLocationWhenInUseUsageDescription: 'Share this Mac’s location when enabled in Device Access.',
        NSPhotoLibraryUsageDescription: 'Find photos and share JPEG copies when enabled in Device Access.',
        NSCalendarsUsageDescription: 'Find or add events when enabled in Device Access.',
        NSCalendarsFullAccessUsageDescription: 'Find or add events when enabled in Device Access.',
        NSRemindersUsageDescription: 'Import selected reminders into Tasks or share reminders through Device Access.',
        NSRemindersFullAccessUsageDescription: 'Import selected reminders into Tasks or share reminders through Device Access.',
        NSLocalNetworkUsageDescription: 'HQ discovers and connects to Hermes and OpenClaw gateways on your local network or Tailscale.',
        NSBonjourServices: ['_openclaw-gw._tcp'],
        NSSpeechRecognitionUsageDescription: 'Show live words during dictation, voice memos and voice chat on this Mac.',
        NSCameraUsageDescription: 'Take a photo for a message when you choose Camera.',
        NSCameraUseContinuityCameraDeviceType: true,
        NSMicrophoneUsageDescription:
          'Use the microphone for dictation and voice conversations with your Hermes Bots.',
        NSHighResolutionCapable: true,
        LSApplicationCategoryType: 'public.app-category.productivity',
      },
    })
    const bundle = join(folder, productName + '.app')
    if (!preview || signingInput) {
      execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', bundle], {
        stdio: 'inherit',
      })
    }
    installWidgets({ bundle, bundleID, productName, version, temp, arch, signer: preview ? signer : undefined })
    installShare({ bundle, bundleID, productName, version, icon, temp, arch, signer: preview ? signer : undefined })
    if (!preview && process.argv.includes('--workspace')) {
      const helper = localV2 ? 'HQ Bot 2 Local Workspace.app' : 'HQ Workspace.app'
      const nested = join(bundle, 'Contents/Helpers', helper)
      const source = join(root, 'release/workspace', arch === 'x64' ? 'x64' : '', helper)
      const places = await json('native/places.json')
      const installed = JSON.parse(
        await readFile(join(source, 'Contents/Resources/workspace-routes.json'), 'utf8'),
      )
      if (JSON.stringify(places) !== JSON.stringify(installed)) throw new Error('Rebuild HQ Workspace first.')
      await mkdir(join(bundle, 'Contents/Helpers'), { recursive: true })
      execFileSync('/usr/bin/ditto', [source, nested])
      // Keep the independently sandboxed Catalyst helper's own entitlements.
      execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', '--preserve-metadata=entitlements', bundle], {
        stdio: 'inherit',
      })
    }
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { stdio: 'inherit' })
    execFileSync('python3', ['-B', join(root, 'scripts/mac_arch.py'), bundle, arch], { stdio: 'inherit' })
    const verifyShortcuts = join(temp, 'verify-shortcuts')
    execFileSync('/usr/bin/xcrun', ['swiftc', '-target', macTarget(arch, '14.0'), join(root, 'scripts/check-mac-shortcuts.swift'), '-o', verifyShortcuts])
    execFileSync(verifyShortcuts, [join(bundle, 'Contents/Resources')], { stdio: 'inherit' })
    console.log('Built and verified', bundle)
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (import.meta.main) await main()
