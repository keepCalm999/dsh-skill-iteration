import { build } from 'esbuild'
import { readFile, writeFile } from 'node:fs/promises'
const options = { bundle: true, legalComments: 'inline', minify: true }
await build({
  ...options,
  entryPoints: ['src/index.ts'],
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile: 'lib/index.js',
})
await build({
  ...options,
  entryPoints: ['src/client.tsx'],
  platform: 'browser',
  external: ['react'],
  format: 'iife',
  globalName: 'plugin',
  loader: { '.css': 'text' },
  outfile: 'lib/client.js',
  banner: { js: "window.__ModuleLoader__.load({ id:'dsh-skill-iteration', factory(require) {" },
  footer: { js: 'return plugin; }});' },
})
const notices = ['# Third-party notices']
for (const name of ['js-yaml', 'zod', 'fflate', 'diff']) {
  const license = await readFile('node_modules/' + name + '/LICENSE', 'utf8')
  notices.push(
    '## ' + name,
    license
      .trim()
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n'),
  )
}
await writeFile('THIRD_PARTY_NOTICES.md', notices.join('\n\n') + '\n')
