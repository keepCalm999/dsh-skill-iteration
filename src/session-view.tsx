/** Read DSH history inside the iteration panel without selecting or resuming archived tasks. */
import * as React from 'react'
import type { SessionLink } from './domain.ts'
import type { zh } from './locales.ts'

type SessionRef = { ready: Promise<object>; release(): void }
export type Destination = string | { parentSessionId: string; childSessionId: string; mode: 'one-shot' }
export interface Reader {
  retain(target: Destination): SessionRef
  SessionProvider: React.ComponentType<{ session: SessionRef; children: React.ReactNode }>
  renderSlot(name: string, props: object): React.ReactNode
  t: (key: keyof typeof zh) => string
}
type View = 'trajectory' | 'chat'
type ViewProps = { renderSlot(name: 'conversation.session', options: { view: View }): React.ReactNode }
function Chat({ renderSlot }: ViewProps) {
  return renderSlot('conversation.session', { view: 'chat' })
}
function Trajectory({ renderSlot }: ViewProps) {
  return renderSlot('conversation.session', { view: 'trajectory' })
}
/** @param props - the native content factory and the visible tab
 * @returns a DSH conversation bound to the current session reference
 */
export function SessionContent({
  view,
  renderFactorySlot,
}: {
  view: View
  renderFactorySlot(name: string, props: object, options: object): React.ReactNode
}) {
  return renderFactorySlot(
    'conversation.content',
    { variant: 'embedded', phase: 'active', hero: false },
    {
      slots: { views: view === 'chat' ? Chat : Trajectory },
    },
  )
}

const labels = { draft: 'analysisChat', old: 'oldChat', new: 'newChat', trial: 'legacyTrial' } as const
/** @param link - stored iteration or trial session
 * @returns localized label key
 */
export function sessionLabel(link: SessionLink) {
  return labels[link.role]
}

/** @param props - the selected record and its owning panel's session slot
 * @returns read-only history with a return action, or an actionable load error
 */
export function ReaderPage({
  t,
  retain,
  SessionProvider,
  renderSlot,
  link,
  close,
  slot,
}: Reader & {
  link: SessionLink
  close: () => void
  slot: string
}) {
  const [ref, set] = React.useState<SessionRef | null>()
  const [view, choose] = React.useState<View>('trajectory')
  React.useEffect(() => {
    let active = true
    let held: SessionRef | undefined
    async function acquire() {
      let address: Destination = link.id
      if (link.child)
        address = { parentSessionId: link.child.parent, childSessionId: link.id, mode: 'one-shot' }
      held = retain(address)
      await held.ready
      if (active) set(held)
    }
    void acquire().catch(() => {
      if (active) set(null)
    })
    return () => {
      active = false
      held?.release()
    }
  }, [link, retain])
  return (
    <section className="si-reader">
      <div className="si-root si-reader-head">
        <div className="si-line">
          <button autoFocus onClick={close}>
            {t('backHistory')}
          </button>
          <h3>{t(sessionLabel(link))}</h3>
          {(['trajectory', 'chat'] as const).map((key) => (
            <button key={key} aria-pressed={key === view} onClick={() => choose(key)}>
              {t(key)}
            </button>
          ))}
        </div>
        {ref === undefined && <progress aria-label={t('loading')} />}
        {ref === null && (
          <p role="alert" className="si-error">
            {t('historyFailed')}
          </p>
        )}
      </div>
      {ref && <SessionProvider session={ref}>{renderSlot(slot, { view })}</SessionProvider>}
    </section>
  )
}
