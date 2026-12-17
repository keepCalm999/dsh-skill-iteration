/** Imports user-owned skill bundles and stores immutable files beside a profile-local SQLite catalog. */
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, writeFileSync, lstatSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { load, JSON_SCHEMA } from 'js-yaml'
import { unzipSync } from 'fflate'
import { z } from 'zod'
import {
  entry,
  Failure,
  getVersion,
  sessionLink,
  skillName,
  type Command,
  type Entry,
  type SessionLink,
  type Version,
} from './domain.ts'

const header = z.object({
  name: skillName,
  description: z.string().trim().min(1).max(3000),
  'disable-model-invocation': z.boolean().optional(),
  'user-invocable': z.boolean().optional(),
})
const MAX_BYTES = 16 * 1024 * 1024
type Import = Extract<Command, { action: 'import' }>
type FileMap = Map<string, Uint8Array>

/** Parse bounded YAML and preserve the Markdown body for DSH.
 * @param md - complete SKILL.md
 * @returns metadata, original header and instructions
 */
export function parse(md: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n([\s\S]+)$/.exec(md)
  if (
    !match ||
    !match[2].trim() ||
    Buffer.byteLength(md) > 65536 ||
    /<\/?skill_(content|instructions|resources)\b/i.test(md)
  )
    throw new Failure('invalid')
  try {
    const info = header.parse(load(match[1], { schema: JSON_SCHEMA }))
    return { ...info, body: match[2].trim(), prefix: md.slice(0, md.length - match[2].length) }
  } catch {
    throw new Failure('invalid')
  }
}

function safePath(path: string) {
  if (
    path.length > 240 ||
    path
      .split('/')
      .some(
        (p) =>
          !p ||
          /[\\:\0-\x1f<>|?*"]|[ .]$|^\.|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(p) ||
          p === 'node_modules',
      )
  )
    throw new Failure('unsafe')
}

function unpack(files: Import['files']): FileMap {
  let total = 0
  const given: FileMap = new Map()
  const names = new Set<string>()
  function add(path: string, bytes: Uint8Array) {
    safePath(path)
    total += bytes.byteLength
    const key = path.toLowerCase()
    if (total > MAX_BYTES || names.size >= 512 || names.has(key)) throw new Failure('unsafe')
    names.add(key)
    given.set(path, bytes)
  }
  if (files.length === 1 && /\.zip$/i.test(files[0].path)) {
    let size = 0,
      count = 0
    try {
      const packed = unzipSync(Buffer.from(files[0].data, 'base64'), {
        filter(file) {
          if (file.name.endsWith('/')) return false
          safePath(file.name)
          size += file.originalSize
          if (size > MAX_BYTES || ++count > 512) throw new Failure('unsafe')
          return true
        },
      })
      for (const [path, bytes] of Object.entries(packed)) add(path, bytes)
      if (given.size !== count) throw new Failure('unsafe')
    } catch {
      throw new Failure('unsafe')
    }
  } else for (const file of files) add(file.path, Buffer.from(file.data, 'base64'))
  const docs = [...given.keys()].filter((k) => /(^|\/)SKILL\.md$/.test(k))
  if (docs.length !== 1) throw new Failure('invalid')
  const prefix = docs[0].slice(0, -8)
  const result: FileMap = new Map()
  for (const [p, b] of given) {
    if (!p.startsWith(prefix)) throw new Failure('invalid')
    result.set(p.slice(prefix.length), b)
  }
  return result
}

function copyAssets(root: string, sub = '', files: FileMap = new Map()) {
  for (const file of readdirSync(join(root, sub))) {
    const path = sub + file
    safePath(path)
    const absolute = join(root, path)
    const stat = lstatSync(absolute)
    if (stat.isDirectory()) copyAssets(root, path + '/', files)
    else if (stat.isFile()) files.set(path, readFileSync(absolute))
    else throw new Failure('unsafe')
  }
  return files
}

/** Registry writes reject stale revisions even when another Host shares the profile. */
export class Registry {
  readonly root: string
  readonly db: DatabaseSync
  invalidate = () => {}
  constructor(root: string) {
    this.root = root
    mkdirSync(root, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(root, 'skills.sqlite'))
    this.db.exec('CREATE TABLE IF NOT EXISTS skills (name TEXT PRIMARY KEY, rev INTEGER, data TEXT NOT NULL)')
    this.db.exec('CREATE TABLE IF NOT EXISTS session_links (id TEXT PRIMARY KEY, data TEXT NOT NULL)')
  }
  /** @param link - identity and navigation data for a single DSH session */
  link(link: SessionLink) {
    this.db
      .prepare('INSERT INTO session_links VALUES (?,?) ON CONFLICT(id) DO NOTHING')
      .run(link.id, JSON.stringify(sessionLink.parse(link)))
  }
  /** @returns session addresses, oldest first within each trial */
  links() {
    return this.db
      .prepare('SELECT data FROM session_links ORDER BY rowid')
      .all()
      .map((row) => sessionLink.parse(JSON.parse(String(row.data))))
      .sort((a, b) => a.created - b.created)
  }
  /** @returns fresh catalog entries ordered by name */
  list() {
    return this.db
      .prepare('SELECT data FROM skills ORDER BY name')
      .all()
      .map((row) => entry.parse(JSON.parse(String(row.data))))
  }
  /** @param name - registered name
   * @param revision - expected revision
   * @returns a detached entry
   */
  read(name: string, revision: number) {
    const row = this.db.prepare('SELECT data FROM skills WHERE name=? AND rev=?').get(name, revision)
    if (!row) throw new Failure('stale')
    return entry.parse(JSON.parse(String(row.data)))
  }
  /** @param skill - detached entry to commit */
  save(skill: Entry) {
    const next = entry.parse({ ...skill, revision: skill.revision + 1 })
    const result = this.db
      .prepare(
        'INSERT INTO skills VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET rev=excluded.rev,data=excluded.data WHERE skills.rev=?',
      )
      .run(skill.name, next.revision, JSON.stringify(next), skill.revision)
    if (!result.changes) throw new Failure('stale')
    this.invalidate()
  }
  /** @param v - version
   * @returns absolute version directory
   */
  path(v: Version) {
    return join(this.root, 'versions', v.folder)
  }
  private store(v: Version, files: FileMap) {
    const root = this.path(v)
    mkdirSync(root, { recursive: true, mode: 0o700 })
    for (const [path, data] of files) {
      safePath(path)
      const target = join(root, path)
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
      writeFileSync(target, data, { flag: 'wx', mode: 0o600 })
    }
  }
  /** @param request - user-selected folder or ZIP and optional duplicate confirmation
   * @returns an outstanding duplicate confirmation or the newly imported name
   */
  import(request: Import) {
    const files = unpack(request.files)
    const md = new TextDecoder('utf-8', { fatal: true }).decode(files.get('SKILL.md'))
    const info = parse(md)
    const old = this.list().find((s) => s.name === info.name)
    if (old && !request.replace) return { duplicate: old.name, revision: old.revision }
    if (old?.revision !== request.replace) throw new Failure('stale')
    if (old?.versions.some((v) => v.status === 'draft')) throw new Failure('pending')
    const skill: Entry = old ?? {
      name: info.name,
      revision: 0,
      current: 1,
      versions: [],
      enabled: false,
      manual: false,
      editable: true,
    }
    if (!old) {
      skill.enabled = info['user-invocable'] !== false
      skill.manual = info['disable-model-invocation'] === true
    }
    const v: Version = {
      number: skill.versions.length + 1,
      folder: randomUUID(),
      created: new Date().toISOString(),
      source: request.source,
      description: info.description,
      md,
      status: 'released',
    }
    this.store(v, files)
    skill.versions.push(v)
    skill.current = v.number
    this.save(skill)
    return { name: skill.name }
  }
  /** @param skill - base skill
   * @param body - proposed instructions only
   * @param origin - message and review evidence
   * @returns number of the stored draft
   */
  draft(skill: Entry, body: string, origin: NonNullable<Version['origin']>) {
    const base = getVersion(skill)
    const original = parse(base.md)
    if (body.trim() === original.body || body.trim().startsWith('---')) throw new Failure('unchanged')
    const md = original.prefix + body.trim() + '\n'
    parse(md)
    const files = copyAssets(this.path(base))
    files.set('SKILL.md', Buffer.from(md))
    const draft: Version = {
      number: skill.versions.length + 1,
      base: base.number,
      folder: randomUUID(),
      created: new Date().toISOString(),
      source: base.source,
      description: original.description,
      md,
      status: 'draft',
      origin,
    }
    this.store(draft, files)
    for (const v of skill.versions) if (v.status === 'draft') v.status = 'discarded'
    skill.versions.push(draft)
    this.save(skill)
    return draft.number
  }
  /** @param request - one policy control or version decision */
  change(request: Extract<Command, { action: 'policy' | 'select' }>) {
    const skill = this.read(request.name, request.revision)
    if (request.action === 'policy') {
      skill[request.field] = request.value
    } else {
      const v = getVersion(skill, request.version)
      if (request.choice === 'restore') {
        if (v.status !== 'released' || skill.versions.some((o) => o.status === 'draft'))
          throw new Failure('pending')
      } else {
        if (v.status !== 'draft' || v.base !== skill.current) throw new Failure('stale')
        if (request.choice === 'discard') {
          v.status = 'discarded'
          this.save(skill)
          return
        }
        if (
          !skill.editable ||
          !v.trial?.before ||
          !v.trial.after ||
          v.trial.error ||
          v.trial.reports?.before?.error ||
          v.trial.reports?.after?.error
        )
          throw new Failure('unverified')
        v.status = 'released'
      }
      skill.current = v.number
    }
    this.save(skill)
  }
  /** @returns a DSH provider exposing only the active versions */
  provider() {
    const candidate = (s: Entry) => {
      const v = getVersion(s),
        info = parse(v.md),
        root = this.path(v)
      return {
        name: s.name,
        description: info.description,
        source: 'skill-iteration',
        provider: 'dsh-skill-iteration',
        resourceBase: { kind: 'directory', path: root },
        path: join(root, 'SKILL.md'),
        invocation: { modelInvocable: s.enabled && !s.manual, userInvocable: s.enabled },
        rank: 350,
        locator: s.revision,
      }
    }
    return {
      name: 'dsh-skill-iteration',
      list: async () =>
        this.list()
          .filter((s) => s.enabled)
          .map(candidate),
      get: async (c: { name: string; locator: number }) => {
        const s = this.list().find((it) => it.enabled && it.name === c.name && it.revision === c.locator)
        if (s) return { ...candidate(s), content: parse(getVersion(s).md).body }
      },
    }
  }
}
