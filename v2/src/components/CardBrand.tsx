import { useEffect, useState } from 'react'
import {
  Bell,
  BellRing,
  Calendar,
  ListChecks,
  Mail,
  MessageCircle,
  MessageSquare,
  NotebookText,
  Package,
  Phone,
  PhoneMissed,
  Voicemail,
  type LucideIcon,
} from 'lucide-react'
import type { AppBrand, AppKind } from '../shared/appBrand'
import { useWebReads } from '../webReads'
import { Brand, brandFor } from './Brand'

// Colours of the system's own kinds of app, as on iPhone. They are artwork, so they don't follow the theme.
const kinds: Record<AppKind, [LucideIcon, string]> = {
  messages: [MessageCircle, '#34c759'],
  mail: [Mail, '#007aff'],
  calendar: [Calendar, '#ff3b30'],
  reminders: [ListChecks, '#007aff'],
  notes: [NotebookText, '#d9a400'],
  phone: [Phone, '#34c759'],
  missedCall: [PhoneMissed, '#ff3b30'],
  voicemail: [Voicemail, '#34c759'],
  signal: [MessageSquare, '#3a76f0'],
  incident: [BellRing, '#ff3b30'],
  deploy: [Package, '#5856d6'],
  notification: [Bell, '#007aff'],
}

/** An app HQ has no logo for shows the icon of its own site, as link previews do. */
function SiteMark({ site, icon: Icon }: { site?: string; icon: LucideIcon }) {
  const enabled = useWebReads()
  const [found, show] = useState<{ site: string; icon?: string }>()
  useEffect(() => {
    if (!site || !enabled) return
    let live = true
    void window.hq
      .call('linkPreview', { url: site })
      .then(({ icon }) => {
        if (live) show({ site, icon })
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [site, enabled])
  if (!enabled || found?.site !== site || !found?.icon) return <Icon size={16} />
  return (
    <span className="brand" aria-hidden>
      <img src={found.icon} width={14} height={14} alt="" onError={() => show(undefined)} />
    </span>
  )
}

/** The app's own mark at the head of a question, alert or draft. Other cards keep their icon. */
export function CardBrand({ brand, icon }: { brand?: AppBrand; icon: LucideIcon }) {
  if (!brand) return <SiteMark icon={icon} />
  if ('slug' in brand) return <Brand slug={brand.slug} />
  if ('app' in brand) {
    const slug = brandFor(brand.app)
    return slug ? <Brand slug={slug} /> : <SiteMark site={brand.site} icon={icon} />
  }
  const [Icon, color] = kinds[brand.kind]
  return (
    <span className="brand brand-kind" aria-hidden style={{ background: color }}>
      <Icon />
    </span>
  )
}
