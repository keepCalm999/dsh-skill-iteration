/** Read-only trial inputs. Uploaded scripts are never executed from a model argument. */
import { createH5 } from './h5.ts'
import type { TrialReport } from './domain.ts'
import { basename, extname, join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { Failure } from './domain.ts'

const request = z.object({ file: z.string(), offset: z.number().int().nonnegative().default(0) })

/** Prepare one fresh copy of the selected input and a bounded, scoped reader.
 * @param opts - selected local bytes and per-run directories
 * @returns trial tool and file names
 */
export async function prepare(opts: {
  name: string
  bytes: Buffer
  skillDir: string
  cwd: string
  python: string
  fresh?: boolean
  report?: TrialReport
  onStep?: (op: TrialReport['steps'][number]['op']) => void
  signal: AbortSignal
}) {
  const { bytes, name, cwd, signal } = opts
  const ext = extname(name).toLowerCase()
  const report = opts.report ?? { steps: [] }
  let h5: Awaited<ReturnType<typeof createH5>> | undefined
  const paths = new Map<string, string>()
  if (bytes.length) {
    if (
      !/^\.(txt|csv|json|md|log|h5|hdf5|tsv|jsonl)$/i.test(ext) ||
      basename(name) !== name ||
      /[\\:\/\0]/.test(name)
    )
      throw new Failure('file')
    const input = join(cwd, 'input' + ext)
    await writeFile(input, bytes, { flag: 'wx', signal })
    if (ext === '.h5' || ext === '.hdf5') {
      h5 = await createH5({ ...opts, report }, input, paths)
    } else paths.set(name, input)
  }
  let used = false
  const tool = {
    name: 'read_trial_file',
    host: 'independent',
    description:
      'Read a trial text file from the supplied list. Returns up to 12000 characters starting at zero-based character offset.',
    parameters: {
      type: 'object',
      properties: { file: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
      required: ['file'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args: unknown, value: string) => [{ type: 'text', text: value }],
    },
    async execute(args: unknown, exec?: { signal: AbortSignal }) {
      const start = Date.now()
      const readSignal = exec?.signal ? AbortSignal.any([signal, exec.signal]) : signal
      readSignal.throwIfAborted()
      opts.onStep?.('readData')
      const { file, offset } = request.parse(args)
      const path = paths.get(file)
      if (!path) {
        report.steps.push({ op: 'readData', ms: Date.now() - start, error: 'unread' })
        return h5 && !paths.size ? 'Call export_trial_h5 first.' : 'Unknown file. Use the supplied names.'
      }
      const content = await readFile(path, { encoding: 'utf8', signal: readSignal })
      const page = content.slice(offset, offset + 12000)
      report.steps.push({
        op: 'readData',
        ms: Date.now() - start,
        info: file,
        error: page.trim() ? undefined : 'unread',
      })
      if (page.trim()) used = true
      return page || 'End of file'
    },
  }
  return {
    names: h5 ? [name] : [...paths.keys()].sort(),
    tool,
    wasRead: () => used,
    tools: bytes.length ? [...(h5?.tools ?? []), tool] : [],
    h5: !!h5,
    close: async () => {
      await h5?.close()
    },
    error: () => h5?.error() ?? (bytes.length && !used ? 'unread' : undefined),
  }
}
