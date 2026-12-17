/** Shared, serializable registry records and validated wire inputs. */
import { z } from 'zod'

export const route = '/api/dsh-skill-iteration'
export const skillName = z
  .string()
  .max(96)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
const id = z.string().min(1).max(256)
const version = z.number().int().positive()
const anchor = z.object({ session: id, message: id })
const revision = z.object({ name: skillName, revision: version })
const feedback = z.string().trim().min(1).max(6000)
export const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({ action: z.literal('trace'), ...anchor.shape }),
  z.object({
    action: z.literal('import'),
    source: id,
    files: z
      .array(z.object({ path: id, data: z.string() }))
      .min(1)
      .max(512),
    replace: version.optional(),
  }),
  z.object({
    action: z.literal('policy'),
    ...revision.shape,
    field: z.enum(['enabled', 'manual', 'editable']),
    value: z.boolean(),
  }),
  z.object({
    action: z.literal('draft'),
    ...anchor.shape,
    ...revision.shape,
    feedback,
    focus: z.array(version).optional(),
    previous: version.optional(),
  }),
  z.object({
    action: z.literal('compare'),
    ...revision.shape,
    version,
    file: z.string().max(2048),
    fresh: z.boolean().optional(),
  }),
  z.object({ action: z.literal('stop'), job: z.uuid() }),
  z.object({ action: z.literal('guide'), job: z.uuid(), feedback }),
  z.object({
    action: z.literal('select'),
    ...revision.shape,
    version,
    choice: z.enum(['adopt', 'restore', 'discard']),
  }),
])
export type Command = z.infer<typeof command>
const record = z.object({
  id,
  text: z.string(),
  ms: z.number().nonnegative(),
  tokens: z.number().int().nonnegative().nullable(),
  calls: z.array(z.string()),
  output: z.string(),
})
const origin = anchor.extend({
  feedback: z.string(),
  sessionB: id,
  depth: version.optional(),
  question: z.string(),
  answer: z.string(),
  provider: id,
  model: id,
  notes: z.string(),
  focus: z.array(z.object({ id: version, tool: z.string(), title: z.string() })).optional(),
  prior: version.optional(),
})
const operation = z.enum(['createEnv', 'checkPython', 'installDeps', 'exportH5', 'readData'])
const report = z.object({
  steps: z.array(
    z.object({
      op: operation,
      ms: z.number().nonnegative(),
      source: z.string().optional(),
      error: z.string().optional(),
      info: z.string().optional(),
    }),
  ),
  error: z.string().optional(),
})
export type TrialReport = z.infer<typeof report>
const trial = z.object({
  job: z.uuid().optional(),
  input: z.string(),
  fresh: z.boolean().optional(),
  reports: z.object({ before: report.optional(), after: report.optional() }).optional(),
  before: record.optional(),
  after: record.optional(),
  error: z.string().optional(),
})
const item = z.object({
  number: version,
  folder: z.uuid(),
  created: z.string(),
  source: id,
  description: z.string().optional(),
  md: z.string(),
  base: version.optional(),
  status: z.enum(['released', 'draft', 'discarded']),
  origin: origin.optional(),
  trial: trial.optional(),
})
export const entry = revision.extend({
  enabled: z.boolean(),
  manual: z.boolean(),
  editable: z.boolean(),
  current: version,
  versions: z.array(item).min(1),
})
export type Entry = z.infer<typeof entry>
export type Version = z.infer<typeof item>
export type Trial = z.infer<typeof trial>
export type Run = z.infer<typeof record>
export type Trace = z.infer<typeof anchor> & {
  question: string
  answer: string
  provider: string
  model: string
  feedback: string
  cwd: string
  loaded: { name: string; version: number }[]
}
export type Job = {
  id: string
  name: string
  phase: 'draft' | 'old' | 'new'
  message: string
  session: string
  stage?: 'tracing' | 'preparing' | 'analyzing' | 'reading' | 'saving' | z.infer<typeof operation>
  report?: TrialReport
  beforeReport?: TrialReport
  before?: Run
  guidance: string[]
  active: boolean
  error?: string
  question?: string
  version?: number
  steps: number
}
/** Navigation survives retries even when the latest trial replaces the result on a version. */
export const sessionLink = z.object({
  id,
  job: z.uuid(),
  created: z.number().int().nonnegative(),
  role: z.enum(['draft', 'old', 'new', 'trial']),
  review: id.optional(),
  child: z.object({ parent: id, message: id, name: skillName }).optional(),
})
export type SessionLink = z.infer<typeof sessionLink>
export type Snapshot = { entries: Entry[]; jobs: Job[]; links: SessionLink[]; organizeFailed: boolean }

/** Safe error key for display through the Client's dictionary. */
export class Failure extends Error {}
/** Look up an immutable version by number.
 * @param skill - registered skill
 * @param n - stored number
 * @returns matching version
 */
export function getVersion(skill: Entry, n = skill.current): Version {
  const found = skill.versions.find((v) => v.number === n)
  if (!found) throw new Failure('stale')
  return found
}
