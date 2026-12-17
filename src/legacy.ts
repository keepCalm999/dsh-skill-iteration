/** One-time indexing of the plugin's pre-0.4 standalone sessions. */
import { existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { z } from 'zod'
import type { Registry } from './registry.ts'
import type { SessionLink } from './domain.ts'

interface RecordHeader {
  id: string
  createdAt: number
  cwd?: string
  origin?: string
  parentSession?: string
}
export interface LegacyHost {
  sessionQuery: { listSessions(): Promise<{ header: RecordHeader; live: boolean }[]> }
  workspaceRegistry: {
    list(): { sessionIds: readonly string[] }[]
    readonly pinnedSessionIds: readonly string[]
    archiveSession(id: string): Promise<void>
  }
}

const uuid = z.uuidv4()

/** Index before archiving. Never stop, unpin or reassign user sessions.
 * @param registry - active plugin profile
 * @param host - DSH catalog and workspace archive service
 * @returns whether any archive should be retried on the next load
 */
export async function organizeLegacy(registry: Registry, host: LegacyHost): Promise<boolean> {
  if (registry.db.prepare('PRAGMA user_version').get()?.user_version !== 0) return false
  const root = join(registry.root, 'runs')
  let failed = false
  if (existsSync(root)) {
    const refs = new Map<string, Pick<SessionLink, 'review' | 'role'>>()
    const sources = new Set<string>()
    for (const skill of registry.list()) {
      for (const { origin, trial } of skill.versions) {
        if (!origin) continue
        sources.add(origin.session)
        const review = origin.sessionB
        refs.set(review, { role: 'draft', review })
        if (trial?.before) refs.set(trial.before.id, { role: 'old', review })
        if (trial?.after) refs.set(trial.after.id, { role: 'new', review })
      }
    }
    const workspace = host.workspaceRegistry
    const records = await host.sessionQuery.listSessions()
    for (const { header, live } of records) {
      const { id, cwd, createdAt } = header
      if (
        !cwd ||
        header.origin ||
        header.parentSession ||
        sources.has(id) ||
        !id.startsWith('si-') ||
        !uuid.safeParse(id.slice(3)).success
      )
        continue
      const parts = relative(root, cwd).split(sep)
      const [job, folder] = parts
      if (
        parts.length !== 2 ||
        !uuid.safeParse(job).success ||
        (folder !== 'review' && !uuid.safeParse(folder).success)
      )
        continue
      const ref = refs.get(id) ?? { role: folder === 'review' ? 'draft' : 'trial' }
      registry.link({ id, job, created: createdAt, ...ref })
      if (workspace.pinnedSessionIds.includes(id) || workspace.list().some((w) => w.sessionIds.includes(id)))
        continue
      if (live) {
        failed = true
        continue
      }
      try {
        await workspace.archiveSession(id)
      } catch {
        failed = true
      }
    }
  }
  if (!failed) registry.db.exec('PRAGMA user_version = 1')
  return failed
}
