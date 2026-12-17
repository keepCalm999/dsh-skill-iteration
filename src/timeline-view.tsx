/** Session evidence beside the feedback editor. The Host rebuilds the plan from the Session on submit. */
import * as React from 'react'
import type { zh } from './locales.ts'
import { attention, planReview, type Timeline, type Action } from './timeline.ts'

type T = (key: keyof typeof zh) => string
interface Props {
  t: T
  timeline: Timeline
  focus: number[]
  change: (ids: number[]) => void
  busy: boolean
}
function elapsed(ms: number, t: T) {
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' ' + t('seconds')
}

function Details({ t, row, sent }: { t: T; row: Action; sent?: Action }) {
  const differs = sent && (row.input !== sent.input || row.output !== sent.output || row.title !== sent.title)
  return (
    <div className="si-extra">
      {row.step != null && (
        <small>
          {t('step')} {row.step} · {row.tool}
        </small>
      )}
      {row.title && <div>{row.title}</div>}
      {row.input && (
        <>
          <small>{t('traceInput')}</small>
          <pre>{row.input}</pre>
        </>
      )}
      {row.output && (
        <>
          <small>{t('traceOutput')}</small>
          <pre>{row.output}</pre>
        </>
      )}
      {!sent && <small>{t('traceOmitted')}</small>}
      {differs && (
        <details>
          <summary>{t('traceDetail')}</summary>
          <pre>{[sent.title, sent.input, sent.output].filter(Boolean).join('\n')}</pre>
        </details>
      )}
    </div>
  )
}

/** List one row per action and let the reviewer reference actions by number.
 * @param props - ordered trace, selection and active review status
 * @returns filterable evidence list
 */
export function TimelineView({ t, timeline, focus, change, busy }: Props) {
  const [filter, setFilter] = React.useState<'all' | 'attention' | 'focus'>('all')
  const [query, search] = React.useState('')
  const list = React.useRef<HTMLDivElement>(null)
  const rows = timeline.rows
  const plan = React.useMemo(
    () => new Map(planReview(timeline, focus).map((row) => [row.id, row])),
    [timeline, focus],
  )
  const selected = new Set(focus)
  const issueCount = rows.filter(attention).length
  const longest = rows.reduce<Action | undefined>((a, b) => ((a?.ms ?? 0) < (b.ms ?? 0) ? b : a), undefined)
  const counts = { all: rows.length, attention: issueCount, focus: focus.length }
  const needle = query.toLowerCase().trim()
  const visible = rows.filter(
    (row) =>
      (filter === 'all' || (filter === 'focus' ? selected.has(row.id) : attention(row))) &&
      (!needle ||
        ['#' + row.id, row.tool, row.title, row.input, row.output, t(row.status)]
          .join(' ')
          .toLowerCase()
          .includes(needle)),
  )
  const clear = () => {
    change([])
    if (filter === 'focus') setFilter('all')
  }
  const toggle = (id: number) => {
    if (selected.has(id)) {
      if (focus.length === 1) clear()
      else change(focus.filter((n) => n !== id))
    } else change([...focus, id].sort((a, b) => a - b))
  }
  if (!rows.length) return null
  return (
    <section className="si-trace">
      <details open>
        <summary className="si-trace-top">
          {t('trace')}{' '}
          <span>
            {t('traceFirst')}
            {timeline.turn}
            {t('traceRound')} · {rows.length} {t('traceItems')}
          </span>
        </summary>
        <small>{t('traceHelp')}</small>
        <div className="si-filters">
          {(['all', 'attention', 'focus'] as const).map((key) => (
            <button
              type="button"
              key={key}
              aria-pressed={filter === key}
              onClick={() => {
                setFilter(key)
                if (list.current) list.current.scrollTop = 0
              }}
            >
              {t(key)} {counts[key]}
            </button>
          ))}
        </div>
        {rows.length > 4 && (
          <input
            type="search"
            placeholder={t('traceSearch')}
            aria-label={t('traceSearch')}
            value={query}
            onChange={(e) => {
              search(e.target.value)
              if (list.current) list.current.scrollTop = 0
            }}
          />
        )}
        <div className="si-actions" ref={list}>
          {!visible.length && <small className="si-extra">{t('traceEmpty')}</small>}
          {visible.map((row) => (
            <div key={row.id} className="si-entry" data-selected={selected.has(row.id)}>
              <input
                type="checkbox"
                aria-label={t('mark') + ' #' + row.id}
                title={t('mark') + ' #' + row.id}
                disabled={busy}
                checked={selected.has(row.id)}
                onChange={() => toggle(row.id)}
              />
              <details>
                <summary>
                  <span className="si-meta">
                    <b>#{row.id}</b>
                    <span className="si-tool">{row.tool}</span>
                    <span className={attention(row) ? 'si-notice' : ''}>{t(row.status)}</span>
                    {row.repeatOf && (
                      <span className="si-notice">
                        {t('repeatOf')} #{row.repeatOf}
                      </span>
                    )}
                    {row.ms != null && (
                      <span className="si-duration">
                        {row === longest && row.ms >= 1000 ? t('longest') + ' · ' : ''}
                        {elapsed(row.ms, t)}
                      </span>
                    )}
                  </span>
                  {row.title && <span className="si-purpose">{row.title}</span>}
                </summary>
                <Details t={t} row={row} sent={plan.get(row.id)} />
              </details>
            </div>
          ))}
        </div>
      </details>
      <div className="si-evidence-footer">
        <small>
          {t('tracePlan')} {plan.size}/{rows.length} {t('tracePartial')}
        </small>
        {!!focus.length && (
          <div className="si-line">
            <span>
              {t('focus')} {focus.map((id) => '#' + id).join(' ')}
            </span>
            <button type="button" disabled={busy} onClick={clear}>
              {t('clearMarks')}
            </button>
          </div>
        )}
        {(!plan.size || focus.some((n) => !plan.has(n))) && <small role="alert">{t('traceLimit')}</small>}
      </div>
    </section>
  )
}
