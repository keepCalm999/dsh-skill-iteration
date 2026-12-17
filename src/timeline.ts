/** A numbered action and its matched result. IDs follow call order even with parallel tools. */
export interface Action {
  id: number
  step?: number
  tool: string
  title: string
  status:
    | 'returned'
    | 'toolError'
    | 'diagnostic'
    | 'background'
    | 'stopRequested'
    | 'unresolved'
    | 'invoked'
    | 'update'
  ms?: number
  repeatOf?: number
  input?: string
  output?: string
}
export interface Timeline {
  turn: number
  rows: Action[]
  limit: number
}

/** @param row - action with a result or a missing result
 * @returns whether to include this action in the attention filter
 */
export function attention(row: Action) {
  return !!row.repeatOf || !['returned', 'invoked', 'update'].includes(row.status)
}

/** @param text - source excerpt
 * @param size - character budget
 * @returns an excerpt preserving both the start and the final diagnostic line
 */
export function shorten(text: string, size: number) {
  if (text.length <= size) return text
  const tail = Math.floor(size / 3)
  return text.slice(0, size - tail - 1) + '…' + text.slice(-tail)
}

/** Select complete records for B. Allocate a short entry for each action before expanding details.
 * @param timeline - selected reply's actions and configured budget
 * @param focus - action numbers explicitly marked for review
 * @returns ordered, size-bounded records identical in preview and review
 */
export function planReview({ rows, limit }: Timeline, focus: number[]) {
  const marked = new Set(focus)
  const priority = (row: Action) => (marked.has(row.id) ? 0 : attention(row) ? 1 : row.tool === 'skill' ? 2 : 3)
  const ranked = [...rows].sort((a, b) => priority(a) - priority(b))
  const chosen = new Map<number, Action>()
  let remaining = limit - 2
  function fit(row: Action) {
    const prev = chosen.get(row.id)
    const delta = JSON.stringify(row).length - (prev ? JSON.stringify(prev).length : chosen.size ? -1 : 0)
    if (delta > remaining) return
    remaining -= delta
    chosen.set(row.id, row)
  }
  for (const row of ranked) {
    const { input, output, ...summary } = row
    fit({ ...summary, title: shorten(summary.title, 68) })
  }
  for (const group of [true, false]) {
    for (const size of [128, 384, 2400]) {
      for (const row of ranked) {
        if (marked.has(row.id) !== group || !chosen.has(row.id)) continue
        fit({
          ...row,
          input: row.input && shorten(row.input, size),
          output: row.output && shorten(row.output, size),
        })
      }
    }
  }
  return [...chosen.values()].sort((a, b) => a.id - b.id)
}
