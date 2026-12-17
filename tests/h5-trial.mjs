/** H5 integration from the repository root. Network access is opt-in via --index. */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { parseArgs } from 'node:util'
import { prepare } from '../src/trial.ts'
import { installOptions } from '../src/h5.ts'

const { values } = parseArgs({
  options: {
    python: { type: 'string', default: 'python' },
    input: { type: 'string', default: 'shiyan/data/inbox/R003/20261119_154550_907.h5' },
    index: { type: 'string' },
    missing: { type: 'boolean' },
  },
})
const fresh = !!values.index
if (fresh) installOptions({ indexUrl: values.index })
const cwd = await mkdtemp(join(tmpdir(), 'review-h5-test-'))
const report = { steps: [] }
let trial
try {
  trial = await prepare({
    bytes: await readFile(values.input),
    name: basename(values.input),
    cwd,
    python: values.python,
    skillDir: resolve('shiyan/skills/h5-view'),
    fresh,
    signal: AbortSignal.timeout(120000),
    report,
  })
  const action = async (name, args = {}) => trial.tools.find((t) => t.name === name).execute(args)
  assert.deepEqual((await readdir(cwd)).sort(), ['h5_view.py', 'input.h5'])
  assert.equal(
    trial.tools.some((t) => t.name === 'install_trial_deps'),
    fresh,
  )
  assert.equal(trial.error(), 'notExported')
  const check = await action('check_trial_python')
  if (values.missing) {
    assert.match(check, /Missing Python dependencies/)
    assert.equal(trial.error(), 'missingDeps')
    assert.match(await action('export_trial_h5'), /Missing Python dependencies/)
    assert.equal(trial.wasRead(), false)
  } else {
    if (fresh) {
      assert.match(check, /Missing Python dependencies/)
      const status = await action('install_trial_deps', { indexUrl: values.index, timeout: 12 })
      assert.match(status, /h5py [0-9]/)
      assert.equal(report.steps.find((s) => s.op === 'installDeps').source, values.index)
    }
    const result = await action('export_trial_h5')
    assert.ok(result.startsWith('{'), result)
    const { files } = JSON.parse(result)
    const csv = files.find((f) => f.endsWith('.csv'))
    assert.ok(csv)
    await action('read_trial_file', { file: csv })
    assert.equal(trial.error(), undefined)
    assert.equal(trial.wasRead(), true)
  }
} finally {
  console.log(report.steps)
  await trial?.close()
  if (dirname(cwd) === tmpdir() && basename(cwd).startsWith('review-h5-test-'))
    await rm(cwd, { recursive: true, force: true })
}
