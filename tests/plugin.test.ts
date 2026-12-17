/** Local registry, replay and isolated Session tests. No model connection. */
import { test, type TestContext } from 'node:test'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { zipSync } from 'fflate'
import { getVersion, command } from '../src/domain.ts'
import { parse, Registry } from '../src/registry.ts'
import { evidence, summarize, type Event } from '../src/trace.ts'
import { prepare } from '../src/trial.ts'
import { installOptions } from '../src/h5.ts'
import { attention, planReview, type Action } from '../src/timeline.ts'
import { Workflow, type Host } from '../src/workflow.ts'
import { organizeLegacy } from '../src/legacy.ts'

const skill = 'precision'
const doc = '---\nname: precision\ndescription: Read a measurement\n---\nUse the measured value.\n'
const base64 = (s: string) => Buffer.from(s).toString('base64')
const pkg = {
  action: 'import' as const,
  source: 'my-folder',
  files: [
    { path: 'my-folder/SKILL.md', data: base64(doc) },
    { path: 'my-folder/scripts/reason.txt', data: base64('attachment') },
  ],
}
const original = { name: skill, revision: 1 }
const source = { session: 'A', message: 'reply' }
const feedback = 'Include row and time.'
const draft = { action: 'draft' as const, ...original, ...source, feedback }
const compare = { action: 'compare' as const, name: skill, revision: 2, version: 2, file: 'input.csv' }
const adopt = { action: 'select' as const, name: skill, version: 2, choice: 'adopt' as const }
const bytes = Buffer.from('time,angle\n1,5')
test('recorded Web answer anchors one review and both trials at the same original message', async (t) => {
  const registry = setup(t)
  const md = doc.replace('Use the measured value.', 'Report the measured value.')
  registry.import({ ...pkg, files: [{ path: 'SKILL.md', data: base64(md) }], replace: 1 })
  const version = getVersion(registry.read(skill, 2))
  const captured = readFileSync(new URL('./recorded/skill-turn.json', import.meta.url), 'utf8')
  const path = registry.path(version).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const { events, expected, expectedSessions } = JSON.parse(
    captured.replace('DIR_PLACEHOLDER', () => JSON.stringify(path).slice(1, -1)),
  )
  assert.deepEqual(evidence({ session: {}, events }, registry, 'A', 'id4', 1000), expected)
  assert.equal(summarize(events, 'A', 20, 'out').tokens, 220)
  const { work, idle } = mock(t, registry, 'ok', events)
  work.start({ ...draft, revision: 2, message: 'id4' }, Buffer.alloc(0))
  assert.equal((await idle()).error, undefined)
  work.start({ ...compare, revision: 3, version: 3 }, bytes)
  assert.equal((await idle()).error, undefined)
  assert.deepEqual(
    registry.links().map(({ role, child }) => ({ role, ...child })),
    expectedSessions,
  )
})
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-skill-tests-'))
  const registry = new Registry(dir)
  t.after(() => {
    registry.db.close()
    if (dirname(dir) === tmpdir() && basename(dir).startsWith('dsh-skill-tests-'))
      rmSync(dir, { recursive: true, force: true })
  })
  registry.import(pkg)
  return registry
}
function text(value: string) {
  return [{ type: 'text', text: value }]
}
function answer(value: string, turn = 1): Event {
  return {
    type: 'assistant/message',
    data: {
      turn,
      message: {
        id: 'reply',
        source: { kind: 'model', model: 'flash', provider: 'local' },
        content: text(value),
      },
      usage: { inputTokens: 12, outputTokens: 5 },
    },
  }
}
const end: Event = { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
function sample(reg: Registry, auto = false) {
  const item = getVersion(reg.list().find((entry) => entry.name === skill)!, 1)
  const loaded = text(
    '<skill_content name="precision">\nBase directory for this skill: ' +
      reg.path(item) +
      '\n<skill_instructions>\n' +
      parse(item.md).body +
      '\n</skill_instructions>\n</skill_content>',
  )
  const events: Event[] = [
    { type: 'turn/start', data: { turn: 0 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: text('Unrelated previous task') } },
    { type: 'turn/start', data: { turn: 1 } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: text('Find the measurement') } },
  ]
  if (auto)
    events.push(
      { type: 'tool/call', data: { callId: 'loader', name: 'skill' } },
      {
        type: 'tool/result',
        data: { message: { id: 'ref', source: { kind: 'tool' }, toolCallId: 'loader', content: loaded } },
      },
    )
  else events.push({ type: 'user/message', data: { source: { kind: 'skill-invocation' }, content: loaded } })
  events.push(
    { type: 'tool/call', data: { name: 'lookup', callId: 'one', arguments: 'token=private' } },
    {
      type: 'tool/result',
      data: {
        message: { id: 'result', source: { kind: 'tool' }, toolCallId: 'one', content: text('row 1') },
      },
    },
    answer('Old answer'),
    end,
    {
      type: 'feedback/message-put',
      data: { sessionId: 'A', item: { messageId: 'reply', rating: 'bad', note: 'Need units' } },
    },
  )
  return { session: {}, events }
}

test('same-name imports need the latest confirmation and preserve immutable folders', async (t) => {
  const r = setup(t)
  assert.deepEqual(r.import(pkg), { duplicate: skill, revision: 1 })
  const zipped = zipSync({ 'SKILL.md': Buffer.from(doc.replace('measured', 'actual')) })
  const file = { path: 'skill.zip', data: Buffer.from(zipped).toString('base64') }
  r.import({ ...pkg, files: [file], replace: 1 })
  assert.throws(() => r.import({ ...pkg, replace: 1 }), /stale/)
  const current = r.read(skill, 2)
  assert.equal(current.current, 2)
  assert.equal(readFileSync(join(r.path(getVersion(current, 1)), 'SKILL.md'), 'utf8'), doc)
  const provider = r.provider()
  const candidate = (await provider.list())[0]
  assert.equal((await provider.get(candidate))?.content, 'Use the actual value.')
  r.change({ action: 'policy', name: skill, revision: 2, field: 'manual', value: true })
  assert.equal(await provider.get(candidate), undefined)
  assert.deepEqual((await provider.list())[0].invocation, { userInvocable: true, modelInvocable: false })
  r.change({ action: 'policy', name: skill, revision: 3, field: 'enabled', value: false })
  assert.deepEqual(await provider.list(), [])
  assert.equal(r.read(skill, 4).versions.length, 2)
})

test('untrusted uploads and invalid writes fail before replacing a skill', (t) => {
  const r = setup(t)
  for (const path of ['../bad', 'NUL.txt', 'dir\\name', 'C:folder', 'folder/.env', 'my-folder/skill.md']) {
    assert.throws(() => r.import({ ...pkg, files: [...pkg.files, { path, data: 'AA==' }] }), /unsafe/)
  }
  const zip = zipSync({ '../outside': bytes, 'SKILL.md': Buffer.from(doc) })
  assert.throws(
    () => r.import({ ...pkg, files: [{ path: 'bad.zip', data: Buffer.from(zip).toString('base64') }] }),
    /unsafe/,
  )
  assert.throws(() => parse(doc.replace('precision', '../other')), /invalid/)
  assert.throws(() => parse(doc + '<skill_content>'), /invalid/)
  assert.equal(command.safeParse({ ...draft, feedback: ' ' }).success, false)
  assert.equal(r.list()[0].current, 1)
})

test('the selected turn includes proven loads only, redacts tool secrets and tracks feedback removal', (t) => {
  const r = setup(t)
  for (const auto of [true, false]) {
    const captured = sample(r, auto)
    const { trace, timeline } = evidence(captured, r, 'A', 'reply', 1000)
    assert.deepEqual(trace, {
      ...source,
      cwd: '',
      question: 'Find the measurement',
      answer: 'Old answer',
      loaded: [{ name: skill, version: 1 }],
      model: 'flash',
      provider: 'local',
      feedback: 'Need units',
    })
    assert.deepEqual(
      timeline.rows.map((row) => row.tool),
      ['skill', 'lookup'],
    )
    assert.equal(timeline.rows[1].input, 'token=[redacted]')
    assert.equal(timeline.rows[1].output, 'row 1')
    captured.events.push({ type: 'feedback/message-delete', data: { sessionId: 'A', messageId: 'reply' } })
    assert.equal(evidence(captured, r, 'A', 'reply', 1000).trace.feedback, '')
    assert.throws(() => evidence(captured, r, 'si-task', 'reply', 1000), /missing/)
  }
  const captured = sample(r, true)
  captured.events[5].data.message!.isError = true
  assert.deepEqual(evidence(captured, r, 'A', 'reply', 1000).trace.loaded, [])
  assert.throws(() => summarize([answer('half')], 'C', 1, 'out'), /model/)
})

test('file reads are confined, and a missing file or EOF cannot count as inspecting data', async (t) => {
  const r = setup(t)
  const opts = {
    bytes,
    name: compare.file,
    skillDir: r.root,
    cwd: r.root,
    python: 'python',
    signal: new AbortController().signal,
  }
  const trial = await prepare(opts)
  await trial.tool.execute({ file: '../skills.sqlite' })
  await trial.tool.execute({ file: compare.file, offset: 1000 })
  assert.equal(trial.wasRead(), false)
  assert.equal(await trial.tool.execute({ file: compare.file, offset: 11 }), '1,5')
  assert.equal(trial.wasRead(), true)
  await assert.rejects(prepare({ ...opts, name: 'input.h5' }), /viewer/)
  await assert.rejects(prepare({ ...opts, name: '../bad.txt' }), /file/)
})

function mock(t: TestContext, r: Registry, mode = 'ok', recorded?: Event[]) {
  const prompts: string[][] = []
  const sessions = new Map<string, Event[]>()
  const disposed: string[] = []
  const calls: string[] = []
  const host: Host = {
    agents: {
      async create(req) {
        const id = req.sessionId
        assert.equal(req.meta.parentSession, 'A')
        assert.equal(req.meta.origin, 'subagent')
        assert.equal(req.meta.delegationDepth, 1)
        const index = prompts.length
        const messages: string[] = []
        const events: Event[] = []
        sessions.set(id, events)
        prompts.push(messages)
        assert.equal(req.agentOptions.provider, recorded ? 'deepseek-official' : 'local')
        assert.equal(req.agentOptions.model, recorded ? 'deepseek-flash' : 'flash')
        let reader: { name: string; execute(input: object): Promise<string> } | undefined
        await req.setup(
          {
            tools: {
              restrict({ allow }) {
                assert.deepEqual(allow, [])
                return () => {}
              },
              register(tool) {
                reader = tool as typeof reader
                return () => {}
              },
            },
          },
          {
            session: {
              append(type, data) {
                assert.equal(type, 'subagent/descriptor')
                assert.equal(data.mode, 'one-shot')
                assert.equal(data.version, 3)
                assert.equal(data.provider, 'dsh-skill-iteration')
              },
            },
          },
        )
        return {
          agent: {
            cancel() {
              calls.push('cancel')
            },
            followup(m) {
              messages.push((m as { content: { text: string }[] }).content[0].text)
            },
            async whenIdle() {
              if (mode === 'wait')
                await new Promise((resolve) => req.signal.addEventListener('abort', resolve, { once: true }))
              if (reader) {
                calls.push(reader.name)
                const file =
                  (index === 2 && mode === 'bad-read') || (index === 1 && mode === 'before-fails')
                    ? 'absent'
                    : compare.file
                await reader.execute({ file })
                events.push({ type: 'tool/call', data: { name: reader.name } })
              }
              events.push(
                answer(
                  index === 0
                    ? JSON.stringify({
                        notes: 'Which row?',
                        body: mode === 'clarify' ? '' : 'Check the row and units.',
                      })
                    : 'reply ' + index,
                ),
                end,
              )
            },
          },
          async dispose() {
            disposed.push(id)
          },
        }
      },
    },
    sessionQuery: {
      async readSession(id) {
        if (id === 'A' && recorded) return { session: {}, events: recorded }
        return id === 'A' ? sample(r) : { session: {}, events: sessions.get(id)! }
      },
    },
  }
  const work = new Workflow(host, r, {
    timeoutMs: 5000,
    traceChars: 1000,
    outputTokens: 1024,
    python: 'python',
  })
  t.after(() => work.close())
  const idle = async () => {
    for (let i = 0; i < 300 && work.jobs()[0]?.active; i++) await delay(5)
    assert.equal(work.jobs()[0].active, false)
    return work.jobs()[0]
  }
  return { work, prompts, idle, disposed, calls }
}

test('B saves a draft with feedback and original assets. C changes only the instructions. Adoption and rollback are separate', async (t) => {
  const r = setup(t)
  const { work, prompts, idle, disposed, calls } = mock(t, r)
  const first = work.start({ ...draft, focus: [2] }, Buffer.alloc(0))
  work.control(first.job, 'Show units')
  assert.throws(() => work.start(draft, bytes), /busy/)
  assert.equal((await idle()).error, undefined)
  assert.equal(prompts[0].length, 2)
  const review = JSON.parse(prompts[0][0].split('\n').at(-1)!)
  assert.deepEqual(review.focus, [2])
  assert.equal(review.tools[1].output, 'row 1')
  assert.match(prompts[0][1], /Show units/)
  const old = r.read(skill, 2)
  const candidate = getVersion(old, 2)
  assert.deepEqual(candidate.origin?.focus, [{ id: 2, tool: 'lookup', title: '' }])
  assert.equal(old.current, 1)
  assert.equal(candidate.origin?.feedback, feedback + '\nShow units')
  assert.equal(parse(candidate.md).prefix, parse(doc).prefix)
  assert.equal(readFileSync(join(r.path(candidate), 'scripts/reason.txt'), 'utf8'), 'attachment')
  assert.throws(() => r.change({ ...adopt, revision: 2 }), /unverified/)
  assert.throws(() => work.start(draft, bytes), /stale/)
  assert.throws(() => work.start(compare, Buffer.alloc(0)), /file/)
  work.start(compare, bytes)
  assert.equal((await idle()).error, undefined)
  assert.equal(new Set(disposed).size, 3)
  assert.deepEqual(
    r.links().map((link) => link.id),
    disposed,
  )
  assert.deepEqual(
    r.links().map((link) => link.role),
    ['draft', 'old', 'new'],
  )
  assert.ok(
    r.links().every((link) => link.review === candidate.origin!.sessionB && link.child?.parent === 'A'),
  )
  assert.deepEqual(calls, ['read_trial_file', 'read_trial_file'])
  assert.equal(prompts[1][0].replace('Use the measured value.', 'Check the row and units.'), prompts[2][0])
  assert.doesNotMatch(prompts[2][0], /Old answer|Include row|Show units|lookup|reply 1/)
  const trial = getVersion(r.read(skill, 4), 2).trial!
  assert.equal(trial.before?.tokens, 17)
  assert.notEqual(trial.before?.output, trial.after?.output)
  assert.ok(existsSync(join(trial.after!.output, 'answer.md')))
  assert.equal(r.list()[0].current, 1)
  r.change({ ...adopt, revision: 4 })
  assert.equal(r.read(skill, 5).current, 2)
  r.change({ ...adopt, revision: 5, choice: 'restore', version: 1 })
  assert.equal(r.read(skill, 6).current, 1)
})

test('a tool call with no data blocks activation and leaves the old version available', async (t) => {
  const r = setup(t)
  const { work, idle } = mock(t, r, 'bad-read')
  work.start(draft, Buffer.alloc(0))
  await idle()
  work.start(compare, bytes)
  assert.equal((await idle()).error, 'unread')
  assert.equal(getVersion(r.read(skill, 4), 2).trial?.error, 'unread')
  assert.throws(() => r.change({ ...adopt, revision: 4 }), /unverified/)
  r.change({ ...adopt, revision: 4, choice: 'discard' })
  assert.equal(r.read(skill, 5).current, 1)
})

test('an unsuccessful baseline still runs the draft and preserves both results without activating it', async (t) => {
  const r = setup(t)
  const { work, idle, disposed } = mock(t, r, 'before-fails')
  work.start(draft, Buffer.alloc(0))
  await idle()
  assert.throws(() => work.start({ ...compare, fresh: true }, bytes), /file/)
  work.start(compare, bytes)
  assert.equal((await idle()).error, 'unread')
  const trial = getVersion(r.read(skill, 4), 2).trial!
  assert.equal(trial.reports?.before?.error, 'unread')
  assert.equal(trial.reports?.after?.error, undefined)
  assert.equal(trial.reports?.after?.steps[0].op, 'readData')
  assert.equal(trial.after?.text, 'reply 2')
  assert.equal(disposed.length, 3)
  assert.throws(() => r.change({ ...adopt, revision: 4 }), /unverified/)
})

test('an installer can select only supported HTTPS indexes and a bounded socket timeout', () => {
  assert.equal(installOptions({}).index, 'https://pypi.org/simple')
  const index = 'https://pypi.tuna.tsinghua.edu.cn/simple'
  assert.deepEqual(installOptions({ indexUrl: index + '/', timeout: 10 }), { index, timeout: 10 })
  for (const args of [
    { indexUrl: index + '?extra=1' },
    { indexUrl: 'file:///tmp/simple' },
    { packages: ['other'] },
    { timeout: 61 },
    { timeout: 0 },
  ]) {
    assert.throws(() => installOptions(args), /invalidInstaller/)
  }
})

test('a matching call ID binds parallel results and timings to the right action without model reasoning', (t) => {
  const r = setup(t)
  const log = sample(r)
  const event = (id: string, ms: number, value: string, isError = false): Event => ({
    type: 'tool/result',
    time: ms,
    data: { message: { id, toolCallId: id, isError, source: { kind: 'tool' }, content: text(value) } },
  })
  const call = (id: string, time: number): Event => ({
    type: 'tool/call',
    time,
    data: {
      callId: id,
      step: 4,
      name: 'pwsh',
      arguments: JSON.stringify({ description: 'Try Python', command: 'python -V', token: 'secret-string' }),
    },
  })
  log.events.splice(
    5,
    2,
    {
      type: 'assistant/message',
      data: {
        message: {
          id: 'update',
          source: { kind: 'model' },
          content: [{ type: 'reasoning', text: 'not-for-logs' }, ...text('Checking the file.')],
        },
      },
    },
    call('first', 100),
    call('second', 105),
    event('second', 250, 'Traceback (most recent call last):'),
    event('first', 180100, '[still running after 180000ms; moved to background job]'),
    call('third', 190000),
    event('third', 190001, 'Failed', true),
    call('fourth', 190002),
  )
  const { timeline } = evidence(log, r, 'A', 'reply', 20000)
  assert.deepEqual(
    timeline.rows.map((row) => [row.id, row.status, row.ms]),
    [
      [1, 'invoked', undefined],
      [2, 'update', undefined],
      [3, 'background', 180000],
      [4, 'diagnostic', 145],
      [5, 'toolError', 1],
      [6, 'unresolved', undefined],
    ],
  )
  assert.equal(timeline.rows[3].repeatOf, 3)
  assert.equal(timeline.rows.filter(attention).length, 4)
  assert.doesNotMatch(JSON.stringify(timeline), /secret-string|not-for-logs/)
  assert.equal(timeline.rows[1].title, 'Checking the file.')
})

test('large traces preserve every action before expanding marked results within the budget', () => {
  const rows: Action[] = Array.from({ length: 39 }, (_, i) => ({
    id: i + 1,
    tool: 'pwsh',
    step: i + 1,
    status: 'returned',
    title: 'Step ' + i,
    input: 'a'.repeat(1000),
    output: 'o'.repeat(1800),
  }))
  const timeline = { turn: 2, limit: 20000, rows }
  const planned = planReview(timeline, [11])
  assert.equal(planned.length, 39)
  assert.equal(planned[10].output, rows[10].output)
  assert.ok(JSON.stringify(planned).length <= 20000)
  const tiny = planReview({ ...timeline, limit: 100 }, [38])
  assert.deepEqual(
    tiny.map((row) => row.id),
    [38],
  )
})

test('a stale selection does not silently submit a review without its evidence', async (t) => {
  const r = setup(t)
  const { work, idle, prompts } = mock(t, r)
  work.start({ ...draft, focus: [99] }, Buffer.alloc(0))
  assert.equal((await idle()).error, 'traceLimit')
  assert.equal(prompts.length, 0)
})

test('stopping an active review cancels the model and releases its Session', async (t) => {
  const r = setup(t)
  const { work, prompts, disposed, idle, calls } = mock(t, r, 'wait')
  const { job } = work.start(draft, Buffer.alloc(0))
  for (let i = 0; i < 300 && !prompts.length; i++) await delay(5)
  work.control(job)
  assert.equal((await idle()).error, 'stopped')
  assert.deepEqual(calls, ['cancel'])
  assert.equal(disposed.length, 1)
  assert.equal(r.list()[0].versions.length, 1)
})

test('insufficient evidence asks a question. Disabling edits keeps the skill invocable', async (t) => {
  const r = setup(t)
  const { work, idle } = mock(t, r, 'clarify')
  work.start(draft, Buffer.alloc(0))
  const job = await idle()
  assert.equal(job.question, 'Which row?')
  assert.equal(job.error, 'clarify')
  assert.equal(r.links()[0].child?.message, 'reply')
  assert.equal(r.links()[0].role, 'draft')
  r.change({ action: 'policy', ...original, field: 'editable', value: false })
  assert.throws(() => work.start({ ...draft, revision: 2 }, Buffer.alloc(0)), /disabled/)
  assert.equal((await r.provider().list()).length, 1)
  assert.equal(r.list()[0].versions.length, 1)
})

test('drafting another registered skill requires evidence it was used in this answer', async (t) => {
  const r = setup(t)
  r.import({ ...pkg, files: [{ path: 'SKILL.md', data: base64(doc.replace('precision', 'alternate')) }] })
  const { work, idle, prompts } = mock(t, r)
  work.start({ ...draft, name: 'alternate' }, Buffer.alloc(0))
  assert.equal((await idle()).error, 'stale')
  assert.equal(prompts.length, 0)
  assert.deepEqual(
    r.list().map((s) => s.versions.length),
    [1, 1],
  )
})

test('rechecking invalidates a previous success before the new runs finish', async (t) => {
  const r = setup(t)
  const { work, idle } = mock(t, r)
  work.start(draft, Buffer.alloc(0))
  await idle()
  work.start(compare, bytes)
  await idle()
  const again = work.start({ ...compare, revision: 4 }, bytes)
  assert.throws(() => r.change({ ...adopt, revision: 5 }), /unverified/)
  work.control(again.job)
  assert.equal((await idle()).error, 'stopped')
  assert.throws(() => r.change({ ...adopt, revision: 6 }), /unverified/)
  assert.equal(r.read(skill, 6).current, 1)
})

test('each repeated pair remains addressable after reopening the registry', async (t) => {
  const r = setup(t)
  const { work, idle } = mock(t, r)
  work.start(draft, Buffer.alloc(0))
  await idle()
  const first = work.start(compare, bytes)
  await idle()
  const second = work.start({ ...compare, revision: 4 }, bytes)
  await idle()
  const reopened = new Registry(r.root)
  const history = (() => {
    try {
      return reopened.links()
    } finally {
      reopened.db.close()
    }
  })()
  const v = getVersion(r.read(skill, 6), 2)
  assert.equal(v.trial?.job, second.job)
  assert.equal(new Set(history.map((link) => link.id)).size, 5)
  assert.ok(history.every((link) => link.review === v.origin?.sessionB))
  assert.deepEqual(
    history.slice(1).map((link) => link.job),
    [first.job, first.job, second.job, second.job],
  )
})

test('legacy indexing only archives ungrouped plugin runs in this profile and honors later unarchives', async (t) => {
  const r = setup(t)
  const root = join(r.root, 'runs')
  mkdirSync(root)
  const run = (dir: string, id = 'si-' + randomUUID()) => ({
    live: false,
    header: {
      id,
      cwd: join(dir, randomUUID(), 'review'),
      createdAt: 1,
    },
  })
  const old = run(root)
  const source = run(root)
  const previous = run(root)
  previous.header.cwd = join(root, randomUUID(), randomUUID())
  const pinned = run(root)
  const grouped = run(root)
  const other = run(join(r.root, 'other', 'runs'))
  const child = run(root)
  const skillEntry = r.read(skill, 1)
  r.draft(skillEntry, 'New instructions.', {
    session: source.header.id,
    message: 'reply',
    sessionB: old.header.id,
    feedback,
    question: 'Q',
    answer: 'A',
    provider: 'local',
    model: 'flash',
    notes: 'test',
  })
  const records = [
    old,
    source,
    previous,
    pinned,
    grouped,
    other,
    run(root, 'ordinary'),
    { ...child, header: { ...child.header, origin: 'subagent' } },
  ]
  const archived: string[] = []
  const host = {
    sessionQuery: {
      async listSessions() {
        return records
      },
    },
    workspaceRegistry: {
      list: () => [{ sessionIds: [grouped.header.id] }],
      pinnedSessionIds: [pinned.header.id],
      async archiveSession(id: string) {
        assert.ok(r.links().some((link) => link.id === id))
        archived.push(id)
      },
    },
  }
  assert.equal(await organizeLegacy(r, host), false)
  assert.deepEqual(archived, [old.header.id, previous.header.id])
  assert.equal(r.links().find((link) => link.id === old.header.id)?.review, old.header.id)
  assert.equal(r.links().find((link) => link.id === previous.header.id)?.review, undefined)
  assert.equal(r.links().length, 4)
  archived.length = 0
  assert.equal(await organizeLegacy(r, host), false)
  assert.deepEqual(archived, [])
})

test('archive rejection preserves the address and allows retry without stopping the session', async (t) => {
  const r = setup(t)
  mkdirSync(join(r.root, 'runs'))
  const header = { id: 'si-' + randomUUID(), cwd: join(r.root, 'runs', randomUUID(), 'review'), createdAt: 2 }
  let busy = true
  const host = {
    sessionQuery: {
      async listSessions() {
        return [{ live: false, header }]
      },
    },
    workspaceRegistry: {
      list: () => [],
      pinnedSessionIds: [],
      async archiveSession(id: string) {
        assert.equal(id, header.id)
        if (busy) throw new Error('active')
      },
    },
  }
  assert.equal(await organizeLegacy(r, host), true)
  assert.equal(r.links()[0].id, header.id)
  busy = false
  assert.equal(await organizeLegacy(r, host), false)
  assert.equal(r.links().length, 1)
})
