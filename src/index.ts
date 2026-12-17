/** DSH Host entry. Only the authenticated owner can import, review or activate skills. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { command, Failure, route } from './domain.ts'
import { Registry } from './registry.ts'
import { configuration, Workflow, type Host } from './workflow.ts'
import type { Event } from './trace.ts'
import { organizeLegacy, type LegacyHost } from './legacy.ts'

type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
  peer?: { principal: { kind: string } },
) => Promise<void>
interface Context extends Host {
  sessionQuery: Host['sessionQuery'] & LegacyHost['sessionQuery']
  workspaceRegistry: LegacyHost['workspaceRegistry']
  effect(start: () => () => void | Promise<void>, name: string): unknown
  on(event: 'session/event', listener: (session: { id: string }, event: Event) => void): void
  profileContext: { dir: string }
  skills: { registerProvider(create: (control: { invalidate(): void }) => object): () => void }
  webServer: {
    register(route: { kind: 'exact'; auth: 'required'; path: string; handler: Handler }): () => void
  }
}
export const inject = ['profileContext', 'skills', 'webServer', 'agents', 'sessionQuery', 'workspaceRegistry']
async function receive(req: IncomingMessage, max: number) {
  const buffers: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > max) throw new Failure('size')
    buffers.push(chunk)
  }
  return Buffer.concat(buffers)
}

function api(registry: Registry, work: Workflow, organization: Promise<boolean>): Handler {
  return async (req, res, peer) => {
    const reply = (status: number, data: object) => {
      res.writeHead(status, { 'Content-Type': 'application/json;charset=utf-8', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    if (
      peer?.principal.kind !== 'owner' ||
      req.method !== 'POST' ||
      req.headers['x-skill-iteration'] !== '1' ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
    )
      return reply(403, { error: 'denied' })
    try {
      const binary = req.headers['x-trial']
      const bytes = await receive(req, (binary ? 256 : 24) * 1024 * 1024)
      const raw = JSON.parse(typeof binary === 'string' ? decodeURIComponent(binary) : bytes.toString('utf8'))
      const checked = command.safeParse(raw)
      if (!checked.success || (binary && checked.data.action !== 'compare')) throw new Failure('invalid')
      const c = checked.data
      const organizeFailed = await organization
      if ('name' in c && work.jobs().some((j) => j.name === c.name && j.active)) throw new Failure('busy')
      switch (c.action) {
        case 'list':
          return reply(200, {
            entries: registry.list(),
            jobs: work.jobs(),
            links: registry.links(),
            organizeFailed,
          })
        case 'trace': {
          const { trace, timeline } = await work.lookup(c.session, c.message)
          return reply(200, { ...trace, timeline })
        }
        case 'import':
          return reply(200, registry.import(c))
        case 'policy':
        case 'select':
          registry.change(c)
          break
        case 'draft':
        case 'compare':
          return reply(200, work.start(c, binary ? bytes : Buffer.alloc(0)))
        case 'stop':
          work.control(c.job)
          break
        case 'guide':
          work.control(c.job, c.feedback)
          break
      }
      reply(200, { ok: true })
    } catch (e) {
      reply(400, { error: e instanceof Failure ? e.message : 'failed' })
    }
  }
}

/** Mount the active-version provider and owner API in the running profile.
 * @param ctx - DSH Host
 * @param config - patch options
 */
export function apply(ctx: Context, config: unknown) {
  const options = configuration.parse(config)
  const registry = new Registry(join(ctx.profileContext.dir, 'skill-iteration'))
  const work = new Workflow(ctx, registry, options)
  const organization = organizeLegacy(registry, ctx).catch(() => true)
  ctx.effect(
    () => async () => {
      await work.close()
      await organization
      registry.db.close()
    },
    'skill-iteration: close',
  )
  ctx.skills.registerProvider((control) => {
    registry.invalidate = () => control.invalidate()
    return registry.provider()
  })
  ctx.on('session/event', (session, event) => work.observe(session.id, event))
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        auth: 'required',
        path: route,
        handler: api(registry, work, organization),
      }),
    'skill-iteration: owner API',
  )
}
