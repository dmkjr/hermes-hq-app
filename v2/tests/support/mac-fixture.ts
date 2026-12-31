import { build } from 'esbuild'
import { cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

// Build an isolated test main process with a fictional native implementation.
// There is no runtime switch to fake permissions in the installed application.
export async function macFixture(dir: string, sample?: 'tasks' | 'usage') {
  const root = join(dir, 'device-fixture')
  const main = join(root, 'electron')
  await mkdir(main, { recursive: true })
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'hq-bot', main: 'electron/main.cjs' }))
  await symlink(resolve('dist/renderer'), join(root, 'renderer'), 'dir')
  await cp(resolve('dist/electron'), main, { recursive: true, filter: (path) => !path.endsWith('/main.cjs') })
  await build({
    entryPoints: ['electron/main.ts'],
    bundle: true,
    outfile: join(main, 'main.cjs'),
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    define: { HQ_MAC_BETA: 'false', HQ_OWN_BOTS: 'false' },
    external: ['electron', 'cpu-features', './crypto/build/Release/sshcrypto.node'],
    plugins: [
      {
        name: 'fictional-device',
        setup(api) {
          if (sample) {
            // Replace only the handler imported by main. Other relative
            // ./agent imports include shared command definitions.
            const fixture = sample === 'usage' ? 'sample-usage' : 'sample-agent'
            api.onResolve({ filter: /^\.\/agent$/ }, ({ importer }) =>
              importer === resolve('electron/main.ts')
                ? { path: resolve('tests/support/' + fixture + '.ts') }
                : undefined,
            )
          }
          api.onResolve({ filter: /^\.\/macBridge$/ }, () => ({
            path: resolve('tests/support/mac-services.ts'),
          }))
        },
      },
    ],
  })
  return root
}
