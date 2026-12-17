/** Native sidebar, chat action and review tab. */
import * as React from 'react'
import { diffLines } from 'diff'
import { zh, en } from './locales.ts'
import type {
  Command,
  Entry,
  Version,
  Run,
  Trace,
  Snapshot,
  Job,
  TrialReport,
  SessionLink,
} from './domain.ts'
import css from './style.css'
import { TimelineView } from './timeline-view.tsx'
import { ReaderPage, SessionContent, sessionLabel, type Destination, type Reader } from './session-view.tsx'
import type { Timeline } from './timeline.ts'

const id = 'dsh-skill-iteration'
const ns = 'skillIteration'
type T = (key: keyof typeof zh) => string
type Base = { t: T }
type Navigation = { navigate: (target: string | SessionLink) => void }
type ReaderHost = Reader & {
  original: (target: string) => void
  useSessions: (select: (list: { phase: 'pending' | 'ready' }) => boolean) => boolean
}
type Props = Base & Navigation & { exit: () => void }
type Tab = ReaderHost & {
  source: string
  useTabInfo: () => { tab: { navigation: { params?: { message?: string } } } }
}
type SlotOptions = {
  name: string
  locale: string
  key?: string
  id?: string
  order?: number
  label?: () => string
  children?: Record<string, { kind: 'single'; scope: 'session' }>
  inject?: (session: string) => object
}
interface Client {
  sessions: { retain(target: Destination, options: object): ReturnType<Reader['retain']> }
  uiWorkspace: { openSession(target: Destination): void }
  effect(setup: () => () => void, description: string): unknown
  locale: { register(key: string, labels: object): () => void; bind(key: string): T }
  slots: {
    inject(key: string, fn: () => () => void): unknown
    register<P>(slot: SlotOptions, component: React.ComponentType<P>): () => void
  }
  layout: {
    selectPanel(key: string | null): void
    panelInfo: { getSnapshot(): { activePanelId: string | null } }
  }
  sidebarRightTabs: { register(definition: object): () => void }
  sidebarRight: {
    openTab(kind: string, options: object): void
    closeIn(session: string, tab: string): void
    openTabs: { getSnapshot(): { sessionId: string; tabId: string; kind: string }[] }
  }
}
export const inject = [
  'slots',
  'locale',
  'layout',
  'sidebarRight',
  'sidebarRightTabs',
  'uiWorkspace',
  'sessions',
]

function Icon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M2 6l8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4" />
    </svg>
  )
}

async function call<R>(cmd: Command, file?: File, signal?: AbortSignal): Promise<R> {
  const json = JSON.stringify(cmd)
  const headers: Record<string, string> = { 'x-skill-iteration': '1', 'content-type': 'application/json' }
  if (file) {
    headers['x-trial'] = encodeURIComponent(json)
    headers['content-type'] = 'application/octet-stream'
  }
  const res = await fetch('/api/dsh-skill-iteration', {
    method: 'POST',
    headers,
    body: file ?? json,
    signal,
    credentials: 'same-origin',
  })
  const value = await res.json()
  if (!res.ok) throw new Error(value.error)
  return value
}

function label(t: T, code?: string) {
  return t(code && Object.hasOwn(zh, code) ? (code as keyof typeof zh) : 'failed')
}

function useCatalog(t: T, navigate: Navigation['navigate']) {
  const [data, set] = React.useState<Snapshot>()
  const [problem, report] = React.useState('')
  const [pending, wait] = React.useState(false)
  const [tick, refresh] = React.useReducer((n) => n + 1, 0)
  React.useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    const update = async () => {
      try {
        const value = await call<Snapshot>({ action: 'list' }, undefined, controller.signal)
        if (controller.signal.aborted) return
        set(value)
        if (value.jobs.some((j) => j.active)) timer = window.setTimeout(update, 900)
      } catch (e) {
        if (!controller.signal.aborted) report(label(t, (e as Error).message))
      }
    }
    void update()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [tick, t])
  const perform = async (action: () => Promise<unknown>) => {
    if (pending) return false
    wait(true)
    report('')
    try {
      await action()
      return true
    } catch (e) {
      report(label(t, (e as Error).message))
      return false
    } finally {
      wait(false)
      refresh()
    }
  }
  return {
    data,
    navigate(target: string | SessionLink) {
      try {
        navigate(target)
      } catch {
        report(t('historyFailed'))
      }
    },
    pending,
    perform,
    send: (cmd: Command, file?: File) => perform(() => call(cmd, file)),
    notices: (
      <>
        {data?.organizeFailed && (
          <div role="alert" className="si-error">
            {t('organizeFailed')}
          </div>
        )}
        {problem && (
          <div role="alert" className="si-error">
            {problem}{' '}
            <button
              onClick={() => {
                report('')
                refresh()
              }}
            >
              {t('retry')}
            </button>
          </div>
        )}
        {(pending || (!data && !problem)) && <progress aria-label={t('loading')} />}
      </>
    ),
    refresh,
  }
}
type Catalog = ReturnType<typeof useCatalog>
type View = Base & { skill: Entry; api: Catalog; job?: Job }
const ref = (s: Entry) => ({ name: s.name, revision: s.revision })

function Progress({ t, api, job }: Base & { api: Catalog; job?: Job }) {
  const [input, set] = React.useState('')
  if (!job) return null
  if (!job.active)
    return job.error ? (
      <div className="si-error" role="alert">
        {label(t, job.error)} {job.question}
      </div>
    ) : null
  return (
    <section className="si-stack" role="status">
      <div className="si-line">
        <h3>
          {t(job.phase === 'draft' ? 'review' : job.phase)} · {t('step')} {job.steps}
        </h3>
        <button disabled={api.pending} onClick={() => void api.send({ action: 'stop', job: job.id })}>
          {t('stop')}
        </button>
      </div>
      <progress />
      {job.stage && <small>{t(job.stage)}</small>}
      {job.report && <Operations report={job.report} t={t} />}
      {job.phase === 'new' && job.beforeReport && (
        <Result t={t} run={job.before} report={job.beforeReport} heading={t('baseline')} />
      )}
      {job.phase === 'draft' && (
        <>
          {job.guidance.map((line, i) => (
            <small key={i}>{line}</small>
          ))}
          <div className="si-line">
            <input
              value={input}
              placeholder={t('guide')}
              aria-label={t('guide')}
              onChange={(e) => set(e.target.value)}
            />
            <button
              disabled={!input.trim() || api.pending}
              onClick={async () => {
                if (await api.send({ action: 'guide', job: job.id, feedback: input })) set('')
              }}
            >
              {t('guide')}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

function Operations({ t, report }: Base & { report: TrialReport }) {
  return (
    <>
      {report.error && (
        <div role="alert" className="si-error">
          {t('checkFailed')} · {label(t, report.error)}
        </div>
      )}
      {!!report.steps.length && (
        <details open={!!report.error || report.steps.some((step) => step.op === 'installDeps')}>
          <summary>
            {t('trialSteps')} · {report.steps.length}
          </summary>
          <ol className="si-ops">
            {report.steps.map((step, i) => (
              <li key={i}>
                <div>
                  {t(step.op)} · {(step.ms / 1000).toFixed(1)} {t('seconds')}
                </div>
                {step.source && <small>{step.source}</small>}
                {step.info && <small>{step.info}</small>}
                {step.error && (
                  <small className="si-notice">
                    {step.error === 'missingDeps' ? t('missingPackages') : label(t, step.error)}
                  </small>
                )}
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  )
}

function Result({ t, run, heading, report }: Base & { run?: Run; heading: string; report?: TrialReport }) {
  return (
    <section className="si-box">
      <h3>{heading}</h3>
      {report && <Operations t={t} report={report} />}
      {run && (
        <>
          <small>
            {(run.ms / 1000).toFixed(1)} {t('seconds')} · {run.tokens ?? '—'} tokens · {t('calls')}{' '}
            {run.calls.length}
          </small>
          <pre>{run.text}</pre>
          <details>
            <summary>{t('session')}</summary>
            <small>
              {run.id}
              <br />
              {run.output}
            </small>
          </details>
        </>
      )}
    </section>
  )
}

function SessionButton({ t, api, link }: Base & { api: Catalog; link: SessionLink }) {
  return (
    <button title={link.id} onClick={() => api.navigate(link)}>
      {t(sessionLabel(link))}
    </button>
  )
}

function EarlierSessions({
  t,
  api,
  links,
  title,
}: Base & { api: Catalog; links: SessionLink[]; title: keyof typeof zh }) {
  if (!links.length) return null
  return (
    <details className="si-earlier">
      <summary>
        {t(title)} · {links.length}
      </summary>
      {links
        .slice()
        .reverse()
        .map((link) => (
          <div className="si-line" key={link.id}>
            <SessionButton api={api} t={t} link={link} />
            <small>
              {new Date(link.created).toLocaleString()} · {link.job.slice(0, 8)}
            </small>
          </div>
        ))}
    </details>
  )
}

function Sessions({ t, api, v }: Base & { api: Catalog; v: Version }) {
  const origin = v.origin!
  const links = api.data!.links.filter((link) => link.review === origin.sessionB)
  const review = links.find((link) => link.role === 'draft')
  const trials = links.filter((link) => link.role !== 'draft')
  const latest = v.trial?.job ?? trials.at(-1)?.job
  return (
    <nav className="si-sessions" aria-label={t('sessionHistory')}>
      <h3>{t('sessionHistory')}</h3>
      <div className="si-line">
        <button title={origin.session} onClick={() => api.navigate(origin.session)}>
          {t('sourceChat')}
        </button>
        {review && <SessionButton api={api} t={t} link={review} />}
        {trials
          .filter((link) => link.job === latest)
          .map((link) => (
            <SessionButton key={link.id} api={api} t={t} link={link} />
          ))}
      </div>
      <EarlierSessions
        api={api}
        t={t}
        links={trials.filter((link) => link.job !== latest)}
        title="earlierTrials"
      />
    </nav>
  )
}

function Unfinished({
  t,
  api,
  skill,
  source,
}: Base & { api: Catalog; skill: Entry; source?: { session: string; message: string } }) {
  const reviews = new Set(skill.versions.map((v) => v.origin?.sessionB))
  const links = api.data!.links.filter(
    (link) =>
      link.child?.name === skill.name &&
      !reviews.has(link.review) &&
      (!source || (link.child.parent === source.session && link.child.message === source.message)),
  )
  return <EarlierSessions t={t} api={api} links={links} title="otherReviews" />
}

function Review({ t, skill, api, job, v }: View & { v: Version }) {
  const [file, pick] = React.useState<File>()
  const [textOnly, confirmText] = React.useState(false)
  const [fresh, setFresh] = React.useState(false)
  const isH5 = /\.h(?:df)?5$/i.test(file?.name ?? '')
  const origin = v.origin,
    trial = v.trial,
    base = skill.versions.find((b) => b.number === v.base)
  const change = (choice: 'restore' | 'adopt' | 'discard') => {
    if (window.confirm(t(choice === 'discard' ? 'reject' : 'confirm')))
      void api.send({ action: 'select', choice, version: v.number, ...ref(skill) })
  }
  const busy = api.pending || job?.active
  const diff = React.useMemo(() => (base ? diffLines(base.md, v.md) : []), [base?.md, v.md])
  return (
    <section className="si-stack">
      <div className="si-line">
        <h3>
          V{v.number} · {t(v.number === skill.current ? 'current' : v.status)}
        </h3>
        <small>{new Date(v.created).toLocaleString()}</small>
      </div>
      {origin && (
        <>
          <Sessions t={t} api={api} v={v} />
          <details>
            <summary>{t('original')}</summary>
            <pre>{origin.question}</pre>
            <pre>{origin.answer}</pre>
            <small>
              A · {origin.session}
              <br />
              {origin.message}
              <br />B · {origin.sessionB}
              <br />
              {origin.model}
            </small>
          </details>
          <div>
            <small>{t('feedback')}</small>
            {origin.feedback}
          </div>
          {!!origin.focus?.length && (
            <div>
              <small>{t('focusHistory')}</small>
              {origin.focus.map((row) => (
                <div key={row.id}>
                  #{row.id} · {row.tool} {row.title}
                </div>
              ))}
            </div>
          )}
          <div>
            <small>{t('note')}</small>
            {origin.notes}
          </div>
        </>
      )}
      {base && (
        <details>
          <summary>
            {t('diff')} · V{base.number} → V{v.number}
          </summary>
          <pre>
            {diff.map((part, i) => (
              <span key={i} className={part.added ? 'si-add' : part.removed ? 'si-remove' : ''}>
                {part.added ? '+ ' : part.removed ? '− ' : ''}
                {part.value}
              </span>
            ))}
          </pre>
        </details>
      )}
      <details>
        <summary>{t('body')}</summary>
        <pre>{v.md}</pre>
      </details>
      {trial && (
        <>
          <small>
            {t('data')} · {trial.input}
          </small>
          {/\.h(?:df)?5 · SHA256/i.test(trial.input) && trial.reports && (
            <small>{t(trial.fresh ? 'freshMode' : 'localTrial')}</small>
          )}
          <div className="si-pair">
            {(trial.before || trial.reports?.before) && (
              <Result t={t} run={trial.before} report={trial.reports?.before} heading={t('baseline')} />
            )}
            {(trial.after || trial.reports?.after) && (
              <Result t={t} run={trial.after} report={trial.reports?.after} heading={t('candidate')} />
            )}
          </div>
          {trial.error && !job?.active && job?.error !== trial.error && (
            <div role="alert" className="si-error">
              {label(t, trial.error)}
            </div>
          )}
          {trial.after && !trial.error && <small>{t('judge')}</small>}
        </>
      )}
      {v.status === 'draft' && !job?.active && (
        <>
          <small>{t('trialTip')}</small>
          <input
            type="file"
            aria-label={t('data')}
            accept=".csv,.json,.txt,.jsonl,.tsv,.log,.md,.h5,.hdf5"
            onChange={(e) => {
              pick(e.target.files?.[0])
              setFresh(false)
              confirmText(false)
            }}
          />
          {isH5 && (
            <div className="si-policy">
              <label>
                <input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} />
                {t('freshTrial')}
              </label>
              <small>{t(fresh ? 'freshInfo' : 'localTrial')}</small>
            </div>
          )}
          {!file && (
            <label>
              <input type="checkbox" checked={textOnly} onChange={(e) => confirmText(e.target.checked)} />
              {t('textOnly')}
            </label>
          )}
          <div className="si-line">
            <button
              disabled={busy || !skill.editable || (!file && !textOnly)}
              onClick={() =>
                void api.send(
                  {
                    action: 'compare',
                    ...ref(skill),
                    version: v.number,
                    file: file?.name ?? '',
                    fresh: isH5 && fresh,
                  },
                  file,
                )
              }
            >
              {t('compare')}
            </button>
            <button
              className="si-solid"
              disabled={busy || !skill.editable || !trial?.after || !!trial.error}
              onClick={() => change('adopt')}
            >
              {t('adopt')}
            </button>
            <button disabled={busy} onClick={() => change('discard')}>
              {t('discard')}
            </button>
          </div>
        </>
      )}
      {v.status === 'released' && v.number !== skill.current && (
        <button
          disabled={busy || skill.versions.some((b) => b.status === 'draft')}
          onClick={() => change('restore')}
        >
          {t('restore')}
        </button>
      )}
    </section>
  )
}

function Row(props: View) {
  const { skill: s, t, api, job } = props
  const active = s.versions.find((v) => v.number === s.current)!
  const pending = s.versions.find((v) => v.status === 'draft')
  const [open, set] = React.useState(false)
  return (
    <article className="si-section">
      <div className="si-head">
        <div>
          <div className="si-line">
            <h2>{s.name}</h2>
            <span className="si-tag">V{s.current}</span>
            {pending && (
              <span className="si-tag">
                {t('draft')} · V{pending.number}
              </span>
            )}
          </div>
          <small>
            {t('source')} · {active.source}
          </small>
        </div>
        <button aria-expanded={open} onClick={() => set(!open)}>
          {t('history')} {open ? '−' : '+'}
        </button>
      </div>
      {active.description && <p>{active.description}</p>}
      <div className="si-line">
        {(['enabled', 'manual', 'editable'] as const).map((field) => (
          <label key={field}>
            <input
              type="checkbox"
              role="switch"
              checked={s[field]}
              disabled={api.pending || job?.active}
              onChange={(e) => void api.send({ action: 'policy', ...ref(s), field, value: e.target.checked })}
            />
            {t(field)}
          </label>
        ))}
      </div>
      <Progress t={t} api={api} job={job} />
      {open && <Unfinished t={t} api={api} skill={s} />}
      {open &&
        s.versions
          .slice()
          .reverse()
          .map((v) => (
            <div className="si-box" key={v.number}>
              <Review {...props} v={v} />
            </div>
          ))}
    </article>
  )
}

async function upload(files: File[], t: T) {
  if (files.length > 512 || files.reduce((n, f) => n + f.size, 0) > 16 * 1024 * 1024) throw new Error('size')
  const items = []
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 16384) text += String.fromCharCode(...bytes.subarray(i, i + 16384))
    items.push({ path: file.webkitRelativePath || file.name, data: btoa(text) })
  }
  const cmd = { action: 'import' as const, source: items[0].path.split('/')[0], files: items }
  const check = await call<{ duplicate?: string; revision?: number }>(cmd)
  if (check.duplicate && window.confirm(check.duplicate + ' · ' + t('duplicate')))
    await call({ ...cmd, replace: check.revision })
}

function CatalogPage({ t, exit, navigate }: Props) {
  const api = useCatalog(t, navigate)
  const [filter, setFilter] = React.useState('all'),
    [query, search] = React.useState('')
  const entries = api.data?.entries.filter(
    (s) =>
      s.name.includes(query.toLowerCase().trim()) && (filter === 'all' || s.enabled === (filter === 'on')),
  )
  const picker = (mode: 'folder' | 'pack') => (
    <span>
      <input
        type="file"
        hidden
        {...(mode === 'folder' ? { webkitdirectory: '' } : { accept: '.zip,.md' })}
        aria-label={t(mode)}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          if (files.length) void api.perform(() => upload(files, t))
        }}
      />
      <button
        className={mode === 'folder' ? 'si-solid' : ''}
        disabled={api.pending}
        onClick={(e) => (e.currentTarget.previousElementSibling as HTMLInputElement).click()}
      >
        {t(mode)}
      </button>
    </span>
  )
  return (
    <div className="si-root">
      <section className="si-main si-stack">
        <div className="si-head">
          <h1>{t('title')}</h1>
          <button onClick={exit}>{t('back')}</button>
        </div>
        <div className="si-line">
          {picker('folder')}
          {picker('pack')}
        </div>
        <small>{t('trust')}</small>
        <div className="si-line">
          <input
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
            placeholder={t('search')}
            aria-label={t('search')}
          />
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label={t('enabled')}>
            {(['all', 'on', 'disabled'] as const).map((key) => (
              <option key={key} value={key}>
                {t(key)}
              </option>
            ))}
          </select>
          <button onClick={api.refresh}>{t('retry')}</button>
        </div>
        {api.notices}
        {api.data && (
          <EarlierSessions
            api={api}
            t={t}
            links={api.data.links.filter((link) => !link.review)}
            title="legacySessions"
          />
        )}
        {entries?.length === 0 && (
          <div className="si-empty">{api.data?.entries.length ? t('noMatch') : t('empty')}</div>
        )}
        {entries?.map((s) => (
          <Row key={s.name} t={t} skill={s} api={api} job={api.data?.jobs.find((j) => j.name === s.name)} />
        ))}
      </section>
    </div>
  )
}

function Panel({ t, session, message, navigate }: Base & Navigation & { session: string; message: string }) {
  const api = useCatalog(t, navigate)
  const [trace, set] = React.useState<Trace & { timeline: Timeline }>()
  const [focus, mark] = React.useState<number[]>([])
  const [name, select] = React.useState(''),
    [input, edit] = React.useState('')
  const [error, fail] = React.useState('')
  React.useEffect(() => {
    const controller = new AbortController()
    call<Trace & { timeline: Timeline }>({ action: 'trace', session, message }, undefined, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) {
          set(value)
          edit(value.feedback)
        }
      })
      .catch((e: Error) => {
        if (!controller.signal.aborted) fail(e.message)
      })
    return () => controller.abort()
  }, [session, message])
  const options =
    api.data?.entries.filter(
      (s) => s.editable && trace?.loaded.some((l) => l.name === s.name && l.version === s.current),
    ) ?? []
  const skill = options.length === 1 ? options[0] : options.find((s) => s.name === name)
  const v = skill?.versions.find((item) => item.status === 'draft')
  const job = api.data?.jobs.find(
    (j) => j.name === skill?.name && j.message === message && j.session === session,
  )
  const latest = api.data?.entries.flatMap((s) =>
    s.versions
      .filter((ver) => ver.origin?.message === message && ver.origin.session === session)
      .map((ver) => ({ s, ver })),
  )
  return (
    <div className="si-root">
      <div className="si-side si-stack">
        <h2>{t('iterate')}</h2>
        {api.notices}
        {error && (
          <p role="alert" className="si-error">
            {label(t, error)}
          </p>
        )}
        {trace && api.data && (
          <>
            <small>
              {t('origin')} · {trace.model}
            </small>
            <p>{trace.question}</p>
            <TimelineView
              t={t}
              timeline={trace.timeline}
              focus={focus}
              change={mark}
              busy={!!job?.active || api.pending}
            />
            {!options.length && !latest?.length && <p>{t('none')}</p>}
            {options.length > 0 && (
              <label>
                {t('label')}{' '}
                <select value={skill?.name ?? ''} onChange={(e) => select(e.target.value)}>
                  {options.length > 1 && <option value="">{t('select')}</option>}
                  {options.map((s) => (
                    <option key={s.name} value={s.name}>
                      {s.name} · V{s.current}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {skill && (
              <>
                <Progress job={job} t={t} api={api} />
                <Unfinished t={t} api={api} skill={skill} source={{ session, message }} />
                {v && (v.origin?.message !== message || v.origin.session !== session) ? (
                  <p>{t('pending')}</p>
                ) : (
                  <>
                    {!job?.active && (
                      <>
                        <label>
                          {t('feedback')}
                          <textarea
                            placeholder={t('hint')}
                            value={input}
                            onChange={(e) => edit(e.target.value)}
                            maxLength={6000}
                          />
                        </label>
                        <small>{t('cost')}</small>
                        <button
                          className="si-solid"
                          disabled={api.pending || !input.trim()}
                          onClick={() =>
                            void api.send({
                              action: 'draft',
                              ...ref(skill),
                              session,
                              message,
                              feedback: input,
                              focus,
                              previous: v?.number,
                            })
                          }
                        >
                          {t(v ? 'rewrite' : 'start')}
                        </button>
                      </>
                    )}
                    {v && <Review key={v.number} t={t} skill={skill} v={v} api={api} job={job} />}
                  </>
                )}
              </>
            )}
            {latest
              ?.filter((item) => item.ver !== v)
              .reverse()
              .map(({ s, ver }) => (
                <details key={s.name + ver.number}>
                  <summary>
                    {s.name} · V{ver.number} · {t(s.current === ver.number ? 'current' : ver.status)} ·{' '}
                    {t('recent')}
                  </summary>
                  <Review t={t} skill={s} v={ver} api={api} />
                </details>
              ))}
          </>
        )}
      </div>
    </div>
  )
}

const mainReader = id + '.main-reader'
const sideReader = id + '.side-reader'
function useReader(props: ReaderHost, slot: string) {
  const [link, show] = React.useState<SessionLink>()
  const trigger = React.useRef<HTMLElement | null>(null)
  const navigate: Navigation['navigate'] = (target) => {
    if (typeof target === 'string') return props.original(target)
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    show(target)
  }
  React.useEffect(() => {
    if (!link) trigger.current?.focus()
  }, [link])
  const reader = link && (
    <ReaderPage
      key={link.id}
      t={props.t}
      link={link}
      slot={slot}
      close={() => show(undefined)}
      retain={props.retain}
      SessionProvider={props.SessionProvider}
      renderSlot={props.renderSlot}
    />
  )
  return { navigate, reader }
}
function Main(props: ReaderHost & { exit: () => void }) {
  const { navigate, reader } = useReader(props, mainReader)
  const ready = props.useSessions((list) => list.phase === 'ready')
  if (!ready) return <progress aria-label={props.t('loading')} />
  return (
    <>
      <div className="si-pages" hidden={!!reader}>
        <CatalogPage t={props.t} exit={props.exit} navigate={navigate} />
      </div>
      {reader}
    </>
  )
}
function Side(props: Tab) {
  const { source, t, useTabInfo } = props
  const message = useTabInfo().tab.navigation.params?.message
  const { navigate, reader } = useReader(props, sideReader)
  if (!message) return <div className="si-root si-side">{t('continue')}</div>
  return (
    <>
      <div className="si-pages" hidden={!!reader}>
        <Panel key={source + message} t={t} session={source} message={message} navigate={navigate} />
      </div>
      {reader}
    </>
  )
}

function Action({
  t,
  messageId,
  open,
  sessionId,
}: Base & { messageId: string; open: (message: string) => void; sessionId: string }) {
  if (sessionId.startsWith('si-')) return null
  return (
    <button className="si-action" title={t('iterate')} onClick={() => open(messageId)}>
      <Icon />
      {t('iterate')}
    </button>
  )
}

/** @param ctx - DSH Web client services */
export function apply(ctx: Client) {
  ctx.effect(() => ctx.locale.register(ns, { zh, en }), 'skill-iteration: labels')
  const t = ctx.locale.bind(ns)
  ctx.effect(
    () => ctx.sidebarRightTabs.register({ id, kind: id, title: () => t('iterate'), icon: Icon }),
    'skill-iteration: review',
  )
  const slot = <P,>(name: string, props: Partial<SlotOptions>, component: React.ComponentType<P>) =>
    ctx.slots.inject(name, () => ctx.slots.register({ name, locale: ns, ...props }, component))
  const original = (target: string) => ctx.uiWorkspace.openSession(target)
  const retain = (target: Destination) =>
    ctx.sessions.retain(target, { source: 'skillIteration', facets: { conversation: true } })
  slot(
    'main',
    {
      key: id,
      children: { [mainReader]: { kind: 'single', scope: 'session' } },
      inject: () => ({ exit: () => ctx.layout.selectPanel(null), original, retain }),
    },
    Main,
  )
  slot('sidebar.panellist', { id, order: 42, label: () => t('title') }, Icon)
  slot(
    'sidebar.right.pane.tab',
    {
      key: id,
      children: { [sideReader]: { kind: 'single', scope: 'session' } },
      inject: (source) => ({ source, original, retain }),
    },
    Side,
  )
  slot(mainReader, {}, SessionContent)
  slot(sideReader, {}, SessionContent)
  slot(
    'conversation.chat.assistant-actions',
    {
      id,
      order: 15,
      inject: () => ({ open: (message: string) => ctx.sidebarRight.openTab(id, { params: { message } }) }),
    },
    Action,
  )
  ctx.effect(() => {
    const node = document.createElement('style')
    node.textContent = css
    document.head.append(node)
    return () => {
      node.remove()
      if (ctx.layout.panelInfo.getSnapshot().activePanelId === id) ctx.layout.selectPanel(null)
      for (const tab of ctx.sidebarRight.openTabs.getSnapshot())
        if (tab.kind === id) ctx.sidebarRight.closeIn(tab.sessionId, tab.tabId)
    }
  }, 'skill-iteration: release views')
}
