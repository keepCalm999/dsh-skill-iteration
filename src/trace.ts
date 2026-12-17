/** Bounded, on-demand evidence for a specific completed answer. */
import type { Trace, Run } from './domain.ts'
import { Failure } from './domain.ts'
import { parse, type Registry } from './registry.ts'
import { shorten, type Action, type Timeline } from './timeline.ts'

interface Message {
  id: string
  source: { kind: string; name?: string; model?: string; provider?: string }
  content: { type: string; text?: string }[]
  toolCallId?: string
  isError?: boolean
}
export interface Event {
  type: string
  time?: number
  data: {
    turn?: number
    step?: number
    message?: Message
    reason?: { kind: string }
    name?: string
    arguments?: string
    callId?: string
    usage?: { inputTokens: number; outputTokens: number }
    sessionId?: string
    messageId?: string
    item?: { messageId: string; note?: string; rating: string }
  } & Partial<Message>
}

function textOf(message?: Partial<Message>) {
  return (
    message?.content
      ?.filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim() ?? ''
  )
}

function secretFree(value: string) {
  return value
    .replace(/\bsk-[a-z0-9_-]{10,}/gi, '[redacted]')
    .replace(
      /(authorization\s*:\s*(?:bearer\s+)?|(?:password|api[_-]?key|token)["']?\s*[:=]\s*["']?)[^\s"']+/gi,
      '$1[redacted]',
    )
}

function argumentsOf(raw: string) {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { title: '', input: shorten(secretFree(raw), 1200) }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    return { title: '', input: shorten(secretFree(raw), 1200) }
  const props: Record<string, unknown> = { ...parsed }
  const title =
    [props.description, props.file_path, props.name, props.reason, props.job_id, props.command].find(
      (value): value is string => typeof value === 'string' && !!value.trim(),
    ) ?? ''
  const input = Object.entries(props)
    .filter(([key]) => key !== 'description')
    .map(([key, value]) => {
      if (/^(password|authorization|token|api[_-]?key)$/i.test(key)) return key + ' = [redacted]'
      const display = typeof value === 'string' ? value : JSON.stringify(value)
      return key === 'command' ? display : key + ' = ' + display
    })
    .join('\n')
  return {
    title: shorten(secretFree(title).replace(/\s+/g, ' ').trim(), 160),
    input: shorten(secretFree(input), 1200),
  }
}

function resultStatus(tool: string, failed: boolean | undefined, output: string): Action['status'] {
  if (failed) return 'toolError'
  if (tool === 'job_kill' && /requested cancel|requested termination/i.test(output)) return 'stopRequested'
  if (/still running after|moved to background job/i.test(output)) return 'background'
  // A shell process can return normally after printing a diagnostic. Keep this distinct from a failed tool.
  if (
    /^(pwsh|bash|shell|exec|job_output)$/.test(tool) &&
    /(?:Traceback \(most recent call last\)|ModuleNotFoundError|No module named|command not found|not recognized|permission denied|(?:^|\s)(?:error|err)[:\s]|timed out|连接已经关闭|拒绝访问|无法将.+识别为)/im.test(
      output,
    )
  )
    return 'diagnostic'
  return 'returned'
}

/** Read only the target turn up to its selected message. A successful load must match a registered version directory and body.
 * @param log - DSH session snapshot
 * @param registry - local version owner
 * @param session - original session id
 * @param message - completed answer id
 * @param limit - maximum tool evidence characters
 * @returns the original question and reply plus actions for the reviewer
 */
export function evidence(
  log: { session: { cwd?: string }; events: Event[] },
  registry: Registry,
  session: string,
  message: string,
  limit: number,
) {
  const events = log.events
  const end = events.findIndex((e) => e.type === 'assistant/message' && e.data.message?.id === message)
  if (end < 0 || session.startsWith('si-')) throw new Failure('missing')
  const answer = events[end].data.message!
  const turn = events[end].data.turn
  const start = events.findIndex((e) => e.type === 'turn/start' && e.data.turn === turn)
  if (
    turn === undefined ||
    start < 0 ||
    !events.slice(end + 1).some((e) => e.type === 'turn/end' && e.data.turn === turn) ||
    !answer.source.provider ||
    !answer.source.model ||
    !textOf(answer)
  )
    throw new Failure('missing')
  const entries = registry.list()
  const trace: Trace = {
    session,
    message,
    cwd: log.session.cwd ?? '',
    answer: secretFree(textOf(answer)),
    question: '',
    model: answer.source.model,
    provider: answer.source.provider,
    feedback: '',
    loaded: [],
  }
  const rows: Action[] = []
  const calls = new Map<string, { row: Action; start?: number }>()
  const previous = new Map<string, number>()
  const capture = (raw: string) => {
    const name = raw.match(/^<skill_content name="([a-z0-9-]+)">/)?.[1]
    const skill = entries.find((s) => s.name === name)
    if (!skill) return
    const v = skill.versions.find((item) => {
      const path = registry.path(item).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
      return (
        raw.includes('Base directory for this skill: ' + path + '\n') &&
        raw.includes('<skill_instructions>\n' + parse(item.md).body + '\n</skill_instructions>')
      )
    })
    if (v && !trace.loaded.some((l) => l.name === name && l.version === v.number))
      trace.loaded.push({ name: skill.name, version: v.number })
    if (v) return skill.name + ' · V' + v.number
  }
  for (const { type, data, time } of events.slice(start, end)) {
    if (type === 'user/message' && data.source?.kind === 'user') {
      if (data.content?.some((b) => b.type !== 'text')) throw new Failure('attachment')
      trace.question += (trace.question ? '\n' : '') + textOf(data)
    }
    if (type === 'user/message' && data.source?.kind === 'skill-invocation') {
      const name = capture(textOf(data))
      if (name) rows.push({ id: rows.length + 1, tool: 'skill', title: name, status: 'invoked' })
    }
    if (type === 'assistant/message') {
      const text = secretFree(textOf(data.message))
      if (text)
        rows.push({
          id: rows.length + 1,
          step: data.step,
          tool: 'assistant',
          title: shorten(text, 160),
          status: 'update',
          output: shorten(text, 1600),
        })
    }
    if (type === 'tool/call' && data.callId && data.name) {
      const { input, title } = argumentsOf(data.arguments ?? '')
      const row: Action = { id: rows.length + 1, tool: data.name, title, step: data.step, status: 'unresolved' }
      if (input) row.input = input
      if (data.arguments) {
        const key = JSON.stringify([data.name, data.arguments])
        const first = previous.get(key)
        if (first) row.repeatOf = first
        else previous.set(key, row.id)
      }
      rows.push(row)
      calls.set(data.callId, { row, start: time })
    }
    if (type === 'tool/result' && data.message) {
      const result = data.message
      const call = calls.get(result.toolCallId ?? '')
      if (!call) continue
      calls.delete(result.toolCallId!)
      const { row } = call
      if (time !== undefined && call.start !== undefined && time >= call.start) row.ms = time - call.start
      const output = textOf(result)
      row.status = resultStatus(row.tool, result.isError, output)
      if (row.tool === 'skill' && !result.isError) {
        const label = capture(output)
        if (label) {
          row.title = label
          row.status = 'invoked'
        }
      } else if (output) row.output = shorten(secretFree(output), 2000)
    }
  }
  if (!trace.question) throw new Failure('missing')
  for (const { type, data } of events.slice(end + 1)) {
    if (data.sessionId !== session) continue
    if (type === 'feedback/message-put' && data.item?.messageId === message)
      trace.feedback = data.item.note ?? data.item.rating
    if (type === 'feedback/message-delete' && data.messageId === message) trace.feedback = ''
  }
  const timeline: Timeline = { turn, rows, limit }
  return { trace, timeline }
}

/** @param events - completed run events
 * @param id - run session id
 * @param ms - elapsed milliseconds
 * @param output - isolated directory
 * @returns last reply and aggregate model usage
 */
export function summarize(events: Event[], id: string, ms: number, output: string): Run {
  const end = events.findLast((e) => e.type === 'turn/end')
  const messages = events.filter((e) => e.type === 'assistant/message')
  const text = textOf(messages.at(-1)?.data.message)
  if (end?.data.reason?.kind !== 'completed' || !text) throw new Failure('model')
  const count = messages.reduce(
    (n, { data: { usage } }) => n + (usage ? usage.inputTokens + usage.outputTokens : NaN),
    0,
  )
  return {
    id,
    ms,
    text,
    tokens: Number.isFinite(count) ? count : null,
    output,
    calls: events.filter((e) => e.type === 'tool/call').map((e) => e.data.name ?? ''),
  }
}
