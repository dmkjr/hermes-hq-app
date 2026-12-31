import { useEffect, useRef, useState } from 'react'
import { hash } from '../shared/identity'
import { useHQ } from '../store'
import type { AppEntry } from './appDirectory'
import { Brand, hasLogo } from './Brand'

const seen = new Map<string, string>()

/** An app's logo: the one HQ draws, else its own picture, else its first letter. */
export function AppMark({ app }: { app: AppEntry }) {
  const community = app.by === 'community'
  const own = !community && hasLogo(app.slug)
  // A community connector's logo comes from its own site, so it follows the link preview setting.
  const allowed = useHQ((s) => s.prefs.linkPreviews) || !community
  const wanted = own || !allowed ? undefined : app.logo
  const key = wanted ? ('url' in wanted ? wanted.url : wanted.slug) : ''
  const [found, show] = useState<{ key: string; logo?: string }>()
  const tile = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!wanted || seen.has(key)) return
    let live = true
    // Only rows on screen ask, so a long list doesn't reach every site on it.
    const watch = new IntersectionObserver(([row]) => {
      if (!row.isIntersecting) return
      watch.disconnect()
      void window.hq.call('connectorDirectory', { action: 'logo', ...wanted }).then(
        ({ logo }) => {
          if (logo) seen.set(key, logo)
          if (live) show({ key, logo })
        },
        () => {},
      )
    })
    if (tile.current) watch.observe(tile.current)
    return () => {
      live = false
      watch.disconnect()
    }
  }, [key])
  if (own) return <Brand slug={app.slug} />
  const logo = key ? (seen.get(key) ?? (found?.key === key ? found.logo : undefined)) : undefined
  const letter = Array.from(app.name.trim())[0]?.toLocaleUpperCase()
  return (
    <span ref={tile} className={'brand ' + (logo ? 'app-logo' : 'app-letter')} aria-hidden="true"
      style={logo ? undefined : { background: 'hsl(' + (hash(app.host ?? app.appId) % 360) + ' 45% 42%)' }}>
      {logo
        ? <img src={logo} alt="" onError={() => { seen.delete(key); show({ key }) }} />
        : letter}
    </span>
  )
}
