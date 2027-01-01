import { build } from 'esbuild'
import { readFile, copyFile } from 'node:fs/promises'
const manifest = JSON.parse(await readFile('package.json', 'utf8'))
if (process.env.HQ_OWN_BOTS !== '0') console.log('“Run Bots on this Mac” is on in this build.')
await build({
  define: {
    HQ_PHONE_RELAY: JSON.stringify(process.env.HQ_PHONE_RELAY ?? ''),
    HQ_MAC_BETA: JSON.stringify(manifest.hqMacBeta === true),
    // An installed app offers “Run Bots on this Mac” unless it was built with HQ_OWN_BOTS=0 (electron/ownBots.ts).
    HQ_OWN_BOTS: JSON.stringify(process.env.HQ_OWN_BOTS !== '0'),
  },
  minifySyntax: !!manifest.previewBundleId,
  entryPoints: ['electron/main.ts', 'electron/preload.ts', 'electron/tile-tools.ts', 'electron/tile-feed.ts', 'electron/listen.ts'],
  outdir: 'dist/electron',
  outExtension: { '.js': '.cjs' },
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  bundle: true,
  external: ['electron'],
  // ssh2 can use optional Node-ABI add-ons. Keep both Mac architectures
  // on the bundled crypto fallback, even when a build host has compiled them.
  plugins: [
    {
      name: 'portable-ssh',
      setup(build) {
        build.onResolve(
          { filter: /^(cpu-features|\.\/crypto\/build\/Release\/sshcrypto\.node)$/ },
          (args) => ({ path: args.path, namespace: 'optional-ssh' }),
        )
        build.onLoad({ filter: /.*/, namespace: 'optional-ssh' }, () => ({
          contents: 'module.exports = undefined',
        }))
      },
    },
  ],
  logLevel: 'info',
})
for (const file of ['jobs.py', 'agent.py', 'tty_host.py', 'tty_host_windows.py', 'LiveWords.swift', 'MapPicture.swift'])
  await copyFile('electron/' + file, 'dist/electron/' + file)

// Dashboard bundles never share the app renderer, preload or storage.
await build({
  entryPoints: ['scripts/plugin-host/host.jsx'],
  outfile: 'dist/electron/dashboard.js',
  bundle: true, minify: true, format: 'iife', platform: 'browser',
  target: 'chrome140', define: { 'process.env.NODE_ENV': '"production"' }, legalComments: 'eof',
})
// Lays out a document's first page in a sealed window, on a computer without Quick Look.
await build({
  entryPoints: ['src/documentPage.ts'],
  outfile: 'dist/electron/document-page.js',
  bundle: true, minify: true, format: 'iife', platform: 'browser', target: 'chrome140', legalComments: 'none',
})
await copyFile('assets/desktop-theme/hermes-hq-theme.js', 'dist/electron/hermes-hq-theme.js')
await copyFile('src/tokens.css', 'dist/electron/dashboard-tokens.css')
await copyFile('src/shared/connectorDirectory.json.gz', 'dist/electron/connectorDirectory.json.gz')
await copyFile('scripts/plugin-host/host.css', 'dist/electron/dashboard.css')
await copyFile('node_modules/@tailwindcss/browser/dist/index.global.js','dist/electron/dashboard-styles.js')

if (process.platform === 'darwin') await import('./build-dock-icons.mjs')
