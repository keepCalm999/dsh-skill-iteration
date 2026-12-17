/** Controlled H5 actions for one side of a comparison. No model-supplied executable, path or package name. */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { access, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { Failure, type TrialReport } from './domain.ts'

const viewerHash = '9e6e4e0d75f2f44c2df88445b94843d0e5937e9aa365fa92891393a90e9c6d16'
const official = 'https://pypi.org/simple'
const mirror = 'https://pypi.tuna.tsinghua.edu.cn/simple'
const installArgs = z
  .object({ indexUrl: z.string().optional(), timeout: z.number().int().positive().max(60).optional() })
  .strict()
const probe = [
  'import json,sys,importlib.util',
  'missing=[n for n in ("h5py","numpy") if importlib.util.find_spec(n) is None]',
  'if missing: print(json.dumps({"missing":missing})); sys.exit(0)',
  'import numpy,h5py',
  'print(json.dumps({"missing":[],"versions":"Python "+sys.version.split()[0]+", h5py "+h5py.__version__+", numpy "+numpy.__version__}))',
].join('\n')
const checkResult = z.object({ missing: z.array(z.enum(['h5py', 'numpy'])), versions: z.string().optional() })
const output = {
  schema: { type: 'string' },
  render: (_args: unknown, value: string) => [{ type: 'text', text: value }],
}
const noArgs = { type: 'object', properties: {}, additionalProperties: false }
type Step = TrialReport['steps'][number]
type Execution = { signal: AbortSignal }
interface Options {
  cwd: string
  skillDir: string
  python: string
  signal: AbortSignal
  fresh?: boolean
  report: TrialReport
  onStep?: (op: Step['op']) => void
}

/** Only use the two supported package indexes. A missing argument selects pip's public default.
 * @param args - model arguments
 * @returns the exact index used and optional connection timeout
 */
export function installOptions(args: unknown) {
  const choice = installArgs.safeParse(args)
  if (!choice.success) throw new Failure('invalidInstaller')
  const index = (choice.data.indexUrl ?? official).replace(/\/$/, '')
  if (index !== official && index !== mirror) throw new Failure('invalidInstaller')
  return { index, timeout: choice.data.timeout }
}

function reason(e: unknown, fallback: string) {
  if (e instanceof Failure) return e.message
  if (e instanceof Error && 'code' in e && e.code === 'ENOENT') return 'missingPython'
  if (fallback === 'installFailed' && e instanceof Error && 'stderr' in e && typeof e.stderr === 'string') {
    if (/timeout|timed out/i.test(e.stderr)) return 'indexTimeout'
    if (/SSL|certificate|connect|network|proxy|resolve|HTTP error/i.test(e.stderr)) return 'indexNetwork'
    if (/no matching distribution|could not find a version/i.test(e.stderr)) return 'missingWheel'
  }
  return fallback
}

async function python(executable: string, args: string[], cwd: string, signal: AbortSignal) {
  const env: NodeJS.ProcessEnv = { PIP_CONFIG_FILE: devNull, PYTHONUTF8: '1' }
  for (const name of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'HOME', 'USERPROFILE']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  const result = await promisify(execFile)(executable, ['-I', '-X', 'utf8', ...args], {
    cwd,
    env,
    signal,
    windowsHide: true,
  })
  return result.stdout.trim()
}

/** Stage the verified viewer and expose check, install and export as explicit model actions.
 * @param opts - immutable trial inputs, environment policy and progress log
 * @param input - the trial's fixed input copy
 * @param paths - files the read-only tool may see after export
 * @returns scoped tools, outcome check and cleanup for this run
 */
export async function createH5(opts: Options, input: string, paths: Map<string, string>) {
  const { cwd, report } = opts
  const source = await readFile(join(opts.skillDir, 'scripts', 'h5_view.py')).catch(() => {
    throw new Failure('viewer')
  })
  if (createHash('sha256').update(source).digest('hex') !== viewerHash) throw new Failure('viewer')
  const script = join(cwd, 'h5_view.py')
  await writeFile(script, source, { flag: 'wx', signal: opts.signal })
  let executable = opts.python
  let envDir: string | undefined
  let ready = false,
    exported = false,
    active = false
  let blocked: string | undefined
  let checked = false
  const attempted = new Set<string>()
  const close = async () => {
    if (envDir && dirname(envDir) === tmpdir() && basename(envDir).startsWith('dsh-h5-')) {
      await rm(envDir, { recursive: true, force: true })
      envDir = undefined
    }
  }
  async function step(
    op: Step['op'],
    signal: AbortSignal,
    fallback: string,
    action: (log: Step) => Promise<string>,
  ) {
    signal.throwIfAborted()
    opts.onStep?.(op)
    const start = Date.now()
    const log: Step = { op, ms: 0 }
    report.steps.push(log)
    try {
      const text = await action(log)
      signal.throwIfAborted()
      return text
    } catch (e) {
      if (signal.aborted) {
        log.error = signal.reason instanceof Failure ? signal.reason.message : 'stopped'
        signal.throwIfAborted()
      }
      log.error = reason(e, fallback)
      throw new Failure(log.error)
    } finally {
      log.ms = Date.now() - start
    }
  }
  async function check(signal: AbortSignal) {
    ready = false
    return step('checkPython', signal, 'pythonImport', async (log) => {
      const result = checkResult.parse(JSON.parse(await python(executable, ['-c', probe], cwd, signal)))
      checked = true
      if (result.missing.length) {
        log.info = result.missing.join(', ')
        throw new Failure('missingDeps')
      }
      ready = true
      log.info = result.versions
      return result.versions ?? 'Dependencies available.'
    })
  }
  async function install(args: unknown, signal: AbortSignal) {
    if (!opts.fresh || !envDir || ready || exported) throw new Failure('invalidInstaller')
    const { index, timeout } = installOptions(args)
    if (!checked) {
      try {
        return await check(signal)
      } catch (error) {
        if (!(error instanceof Failure && error.message === 'missingDeps')) throw error
      }
    }
    if (attempted.has(index)) throw new Failure('indexTried')
    attempted.add(index)
    await step('installDeps', signal, 'installFailed', async (log) => {
      log.source = index
      if (timeout) log.info = '--timeout ' + timeout
      await python(
        executable,
        [
          '-m',
          'pip',
          '--isolated',
          '--disable-pip-version-check',
          '--no-input',
          '--no-cache-dir',
          'install',
          '--only-binary=:all:',
          '--no-deps',
          '--retries',
          '0',
          '--index-url',
          index,
          ...(timeout ? ['--timeout', String(timeout)] : []),
          'h5py',
          'numpy',
        ],
        cwd,
        signal,
      )
      return 'Installed.'
    })
    return check(signal)
  }
  async function exportFile(signal: AbortSignal) {
    if (!ready) await check(signal)
    if (!exported) {
      await step('exportH5', signal, 'badH5', async (log) => {
        const out = await mkdtemp(join(cwd, 'export-'))
        await python(executable, [script, input, '--no-video', '--out', out], cwd, signal)
        const root = join(out, 'input')
        const meta = join(root, 'meta.json')
        const [, names] = await Promise.all([access(meta), readdir(join(root, 'csv'))]).catch(() => {
          throw new Failure('noFiles')
        })
        const csv = names.filter((name) => name.endsWith('.csv')).sort()
        paths.set('meta.json', meta)
        for (const file of csv) paths.set(file, join(root, 'csv', file))
        log.info = csv.length + ' CSV'
        exported = true
        return 'Exported.'
      })
    }
    return JSON.stringify({ files: [...paths.keys()], video: false })
  }
  function tool(
    name: string,
    description: string,
    parameters: object,
    perform: (args: unknown, signal: AbortSignal) => Promise<string>,
  ) {
    return {
      name,
      description,
      parameters,
      output,
      host: 'independent',
      async execute(args: unknown, exec?: Execution) {
        const signal = exec?.signal ? AbortSignal.any([opts.signal, exec.signal]) : opts.signal
        if (active) return 'Wait for the previous operation before trying the next one.'
        active = true
        try {
          const result = await perform(args, signal)
          blocked = undefined
          return result
        } catch (e) {
          signal.throwIfAborted()
          const code = reason(e, 'failed')
          if (!exported) blocked = code
          const info = report.steps.at(-1)?.info
          if (code === 'missingDeps')
            return (
              'Missing Python dependencies: ' +
              info +
              (opts.fresh
                ? '. Use install_trial_deps according to this skill.'
                : '. Installation was not authorized. Report the missing dependency.')
            )
          return (
            'Operation failed: ' +
            code +
            '. Use only the provided tools. Follow the skill’s fallback policy, if any. Report any unresolved issue.'
          )
        } finally {
          active = false
        }
      },
    }
  }
  const tools = [
    tool('check_trial_python', 'Check the trial interpreter for h5py and numpy.', noArgs, (_args, signal) =>
      check(signal),
    ),
    tool(
      'export_trial_h5',
      'Run this skill’s verified H5 viewer against the selected input and return the CSV and metadata filenames. No video.',
      noArgs,
      (_args, signal) => exportFile(signal),
    ),
  ]
  if (opts.fresh) {
    tools.push(
      tool(
        'install_trial_deps',
        'Install h5py and numpy wheels into this trial only. Follow the skill’s index and fallback policy. Omit indexUrl to use standard PyPI. Only supported package indexes, once each.',
        {
          type: 'object',
          properties: {
            indexUrl: { type: 'string', description: 'HTTPS Python package index URL ending in /simple' },
            timeout: { type: 'integer', minimum: 1, maximum: 60, description: 'Socket timeout in seconds' },
          },
          additionalProperties: false,
        },
        install,
      ),
    )
    try {
      await step('createEnv', opts.signal, 'envFailed', async (log) => {
        envDir = await mkdtemp(join(tmpdir(), 'dsh-h5-'))
        await python(opts.python, ['-m', 'venv', '--copies', envDir], cwd, opts.signal)
        executable =
          process.platform === 'win32' ? join(envDir, 'Scripts', 'python.exe') : join(envDir, 'bin', 'python')
        log.info = 'venv'
        return 'Ready.'
      })
    } catch (error) {
      await close()
      throw error
    }
  }
  return { tools, close, error: () => (exported ? undefined : (blocked ?? 'notExported')) }
}
