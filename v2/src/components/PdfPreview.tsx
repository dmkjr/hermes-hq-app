import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search, ZoomIn, ZoomOut } from 'lucide-react'
import { errorText } from '../shared/identity'
import { linkTarget } from '../shared/linkTarget'
import { uiText } from '../shared/localization'
import { errorWords } from '../shared/errorWords'
import {
  matchParts,
  pageNumber,
  pageText,
  pdfMatches,
  pdfZoom,
  zoomTo,
  type PageText,
  type PDFMatch,
} from '../shared/pdfText'
import { openWebLink } from '../store'
import { openPDF, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from './pdfDocument'
import { Button, Feedback } from './ui'
import './pdfPreview.css'

type Size = { width: number; height: number }
type Link = { box: number[]; url?: string; dest?: unknown }
// A page is drawn while it is near the view. Its place stays the same size when it is not.
const near = '900px 0px'
const maxPixels = 16_000_000
const PINCH_DEBOUNCE_MS = 120

const PdfPage = memo(function PdfPage({
  doc,
  index,
  size,
  scale,
  pinchRatio,
  root,
  text,
  matches,
  current,
  aim,
  measured,
  go,
}: {
  doc: PDFDocumentProxy
  index: number
  size: Size
  scale: number
  pinchRatio: number
  root: HTMLElement
  text?: PageText
  matches: PDFMatch[]
  current?: PDFMatch
  aim: React.RefObject<PDFMatch | undefined>
  measured: (index: number, size: Size) => void
  go: (dest: unknown) => void
}) {
  const holder = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLDivElement>(null)
  const [near_, show] = useState(false)
  const [page, open] = useState<PDFPageProxy>()
  const [drawn, setDrawn] = useState<HTMLElement[]>()
  const [links, setLinks] = useState<Link[]>([])
  const [error, fail] = useState('')
  useEffect(() => {
    const watcher = new IntersectionObserver(([entry]) => show(entry.isIntersecting), {
      root,
      rootMargin: near,
    })
    watcher.observe(holder.current!)
    return () => watcher.disconnect()
  }, [root])
  useEffect(() => {
    if (!near_ || page) return
    let active = true
    doc
      .getPage(index + 1)
      .then((value) => {
        if (!active) return
        const { width, height } = value.getViewport({ scale: 1 })
        measured(index, { width, height })
        open(value)
      })
      .catch((e) => {
        if (active) fail(errorText(e))
      })
    return () => {
      active = false
    }
  }, [near_, page, doc, index, measured])
  useEffect(() => {
    let active = true
    page
      ?.getAnnotations()
      .then((all) => {
        if (active)
          setLinks(
            all
              .filter((a) => a.subtype === 'Link' && (a.url || a.dest))
              .map((a) => ({ box: a.rect, url: a.url, dest: a.dest })),
          )
      })
      .catch((e) => {
        if (active) fail(errorText(e))
      })
    return () => {
      active = false
    }
  }, [page])
  useEffect(() => {
    const target = holder.current,
      layer = words.current
    if (!near_ || !page || !target || !layer) return
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    // A large page at high zoom still fits in one drawing surface.
    const sharp = Math.min(
      window.devicePixelRatio || 1,
      Math.sqrt(maxPixels / (viewport.width * viewport.height)),
    )
    canvas.width = Math.ceil(viewport.width * sharp)
    canvas.height = Math.ceil(viewport.height * sharp)
    canvas.setAttribute('aria-hidden', 'true')
    const drawing = page.render({
      canvas,
      viewport,
      transform: sharp === 1 ? undefined : [sharp, 0, 0, sharp, 0, 0],
    })
    layer.replaceChildren()
    const layout = new TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport })
    let active = true
    drawing.promise
      .then(() => {
        if (!active) return
        // The earlier size stays up until the sharper one is ready.
        target.querySelector('canvas')?.remove()
        target.prepend(canvas)
      })
      .catch((e) => {
        if (active) fail(errorText(e))
      })
    layout
      .render()
      .then(() => {
        if (!active) return
        // The words lie over the drawn ones, at the document's own size.
        for (const word of layout.textDivs)
          word.style.fontSize = 'calc(var(--text-scale-factor) * var(--font-height))'
        setDrawn([...layout.textDivs])
      })
      .catch(() => {
        /* The picture still shows. */
      })
    return () => {
      active = false
      drawing.cancel()
      layout.cancel()
      setDrawn(undefined)
    }
  }, [near_, page, scale])
  useEffect(() => {
    if (!near_) {
      holder.current?.querySelector('canvas')?.remove()
      words.current?.replaceChildren()
      page?.cleanup()
    }
  }, [near_, page])
  useEffect(() => {
    if (!drawn || !text) return
    const ranges = (match: PDFMatch) =>
      matchParts(text, match).flatMap(({ piece, from, to }) => {
        const node = drawn[piece]?.firstChild
        if (!(node instanceof Text) || node.length < to) return []
        const range = new Range()
        range.setStart(node, from)
        range.setEnd(node, to)
        return [range]
      })
    const found = highlight('hq-pdf-results'),
      chosen = highlight('hq-pdf-current')
    const all = matches.filter((m) => m !== current).flatMap(ranges)
    const here = current ? ranges(current) : []
    all.forEach((r) => found.add(r))
    here.forEach((r) => chosen.add(r))
    // Only a new match moves the view. Scrolling away from one is left alone.
    if (here[0] && aim.current === current) {
      aim.current = undefined
      const box = here[0].getBoundingClientRect(),
        view = root.getBoundingClientRect()
      if (box.top < view.top + 20 || box.bottom > view.bottom - 20)
        root.scrollTop += box.top - view.top - view.height / 3
      if (box.left < view.left || box.right > view.right)
        root.scrollLeft += box.left - view.left - view.width / 3
    }
    return () => {
      all.forEach((r) => found.delete(r))
      here.forEach((r) => chosen.delete(r))
    }
  }, [drawn, text, matches, current, root, aim])
  const view = page?.getViewport({ scale })
  return (
    <div
      className="pdf-page"
      ref={holder}
      data-page={index + 1}
      role="group"
      aria-label={uiText('Page') + ' ' + (index + 1)}
      style={
        pinchRatio !== 1
          ? {
              width: size.width * scale,
              height: size.height * scale,
              transform: `scale(${pinchRatio})`,
              transformOrigin: 'top center',
            }
          : { width: size.width * scale, height: size.height * scale }
      }
    >
      <div
        className="pdf-words"
        ref={words}
        style={{ '--total-scale-factor': scale } as React.CSSProperties}
      />
      {view &&
        near_ &&
        links.map((link, i) => {
          const web = linkTarget(link.url)?.kind === 'web' ? link.url : undefined
          if (!web && !link.dest) return
          const [a, b] = view.convertToViewportPoint(link.box[0], link.box[1])
          const [c, d] = view.convertToViewportPoint(link.box[2], link.box[3])
          return (
            <button
              key={i}
              className="pdf-link"
              title={web}
              aria-label={web || uiText('Go to page')}
              style={{
                left: Math.min(a, c),
                top: Math.min(b, d),
                width: Math.abs(c - a),
                height: Math.abs(d - b),
              }}
              onClick={() => (web ? openWebLink(web) : go(link.dest))}
            />
          )
        })}
      {error && <p role="alert">{errorWords(error)}</p>}
    </div>
  )
})
function highlight(name: string) {
  let value = CSS.highlights.get(name)
  if (!value) CSS.highlights.set(name, (value = new Highlight()))
  return value
}
const none: PDFMatch[] = []

export default function PdfPreview({ data, name }: { data: string; name: string }) {
  const [stage, setStage] = useState<HTMLDivElement | null>(null)
  const [doc, setDoc] = useState<PDFDocumentProxy>()
  const [error, fail] = useState('')
  const [tick, retry] = useState(0)
  const [lock, ask] = useState<{ answer: (password: string) => void; wrong: boolean }>()
  const [password, type] = useState('')
  const [sizes, setSizes] = useState<Size[]>([])
  const [metrics, setMetrics] = useState({ width: 0, padTop: 12, gap: 12 })
  const [zoom, setZoom] = useState(1)
  const [previewZoom, setPreviewZoom] = useState<number | undefined>(undefined)
  const [page, setPage] = useState(1)
  const [typed, typePage] = useState<string>()
  const [query, search] = useState('')
  const [texts, setTexts] = useState<(PageText | undefined)[]>([])
  const [reading, setReading] = useState(false)
  const [chosen, choose] = useState(0)
  const anchor = useRef<{ page: number; part: number } | undefined>(undefined)

  useEffect(() => {
    let active = true
    setDoc(undefined)
    fail('')
    let task: ReturnType<typeof openPDF> | undefined
    try {
      task = openPDF(data, (answer, wrong) => {
        if (active) {
          type('')
          ask({ answer, wrong })
        }
      })
    } catch (e) {
      fail(errorText(e))
      return
    }
    task.promise
      .then(async (value) => {
        const { width, height } = (await value.getPage(1)).getViewport({ scale: 1 })
        if (!active) return
        ask(undefined)
        setSizes(Array.from({ length: value.numPages }, () => ({ width, height })))
        setTexts([])
        setDoc(value)
      })
      .catch(() => {
        if (active) {
          ask(undefined)
          fail(uiText('This PDF could not be read. Save a copy to open it in another app.'))
        }
      })
    return () => {
      active = false
      void task.destroy().catch(() => {})
    }
  }, [data, tick])

  useLayoutEffect(() => {
    if (!stage) return
    const measure = () => {
      const style = getComputedStyle(stage)
      const padTop = parseFloat(style.paddingTop)
      const gap = parseFloat(style.rowGap || style.gap)
      const nextPad = Number.isFinite(padTop) ? padTop : 12
      const nextGap = Number.isFinite(gap) ? gap : 12
      setMetrics((old) =>
        old.width === stage.clientWidth && old.padTop === nextPad && old.gap === nextGap
          ? old
          : { width: stage.clientWidth, padTop: nextPad, gap: nextGap },
      )
    }
    measure()
    const watcher = new ResizeObserver(measure)
    watcher.observe(stage)
    return () => watcher.disconnect()
  }, [stage])

  const measured = useCallback(
    (index: number, size: Size) =>
      setSizes((old) =>
        old[index]?.width === size.width && old[index].height === size.height ? old : old.with(index, size),
      ),
    [],
  )
  // At Fit, the widest page fills the view, up to a comfortable reading width.
  const widest = Math.max(1, ...sizes.map((s) => s.width))
  const width = metrics.width
  const scale = (Math.min(Math.max(120, width - 32), 1000) / widest) * zoom
  const shownZoom = previewZoom ?? zoom
  const pinchRatio = previewZoom !== undefined && zoom > 0 ? previewZoom / zoom : 1

  const pageTops = useMemo(() => {
    const tops = new Array<number>(sizes.length)
    let y = metrics.padTop
    for (let i = 0; i < sizes.length; i++) {
      tops[i] = y
      y += sizes[i].height * scale + metrics.gap
    }
    return tops
  }, [sizes, scale, metrics.padTop, metrics.gap])
  const pageTopsRef = useRef(pageTops)
  pageTopsRef.current = pageTops

  const place = useCallback(
    (n: number) => stage?.querySelector<HTMLElement>('[data-page="' + n + '"]'),
    [stage],
  )
  const show = useCallback(
    (n: number) => {
      const target = place(n)
      if (stage && target)
        stage.scrollTop += target.getBoundingClientRect().top - stage.getBoundingClientRect().top - 12
    },
    [stage, place],
  )
  const go = useCallback(
    async (dest: unknown) => {
      const where = typeof dest === 'string' ? await doc?.getDestination(dest) : dest
      const first = Array.isArray(where) ? where[0] : undefined
      if (first === undefined) return
      show((typeof first === 'number' ? first : await doc!.getPageIndex(first)) + 1)
    },
    [doc, show],
  )
  const scrollRaf = useRef(0)
  useEffect(
    () => () => {
      if (scrollRaf.current) cancelAnimationFrame(scrollRaf.current)
    },
    [],
  )
  const updatePageFromScroll = useCallback(() => {
    scrollRaf.current = 0
    if (!stage) return
    const tops = pageTopsRef.current
    if (!tops.length) return
    const line = stage.scrollTop + stage.clientHeight / 3
    let low = 0,
      high = tops.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (tops[middle] <= line) low = middle
      else high = middle - 1
    }
    const end = stage.scrollTop > 0 && stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2
    setPage((end ? tops.length - 1 : low) + 1)
  }, [stage])
  const onScroll = useCallback(() => {
    if (!scrollRaf.current) scrollRaf.current = requestAnimationFrame(updatePageFromScroll)
  }, [updatePageFromScroll])

  const pinchTarget = useRef<number | undefined>(undefined)
  const pinchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const pinchRatioRef = useRef(pinchRatio)
  pinchRatioRef.current = pinchRatio
  useEffect(
    () => () => {
      if (pinchTimer.current !== undefined) clearTimeout(pinchTimer.current)
    },
    [],
  )
  function resize(next: number) {
    if (pinchTimer.current !== undefined) {
      clearTimeout(pinchTimer.current)
      pinchTimer.current = undefined
    }
    const activePinchRatio = pinchRatioRef.current
    pinchTarget.current = undefined
    setPreviewZoom(undefined)
    const target = place(page)
    if (target && stage) {
      const box = target.getBoundingClientRect()
      const unscaledHeight =
        target.offsetHeight || (activePinchRatio > 0 ? box.height / activePinchRatio : box.height)
      if (unscaledHeight > 0) {
        anchor.current = { page, part: (stage.getBoundingClientRect().top - box.top) / unscaledHeight }
      }
    }
    setZoom(zoomTo(next))
  }
  const resizeRef = useRef(resize)
  resizeRef.current = resize
  // The same part of the page stays in view while its size changes.
  useLayoutEffect(() => {
    const held = anchor.current
    anchor.current = undefined
    const target = held && place(held.page)
    if (!target || !stage) return
    const box = target.getBoundingClientRect()
    stage.scrollTop += box.top - stage.getBoundingClientRect().top + held.part * box.height
  }, [zoom])
  const pinch = useRef<(delta: number) => void>(() => {})
  pinch.current = (delta) => {
    const base = pinchTarget.current ?? zoomRef.current
    const next = zoomTo(base * Math.exp(-delta / 200))
    pinchTarget.current = next
    setPreviewZoom(next)
    if (pinchTimer.current !== undefined) clearTimeout(pinchTimer.current)
    pinchTimer.current = setTimeout(() => {
      pinchTimer.current = undefined
      const committed = pinchTarget.current
      pinchTarget.current = undefined
      setPreviewZoom(undefined)
      if (committed !== undefined && committed !== zoomRef.current) {
        resizeRef.current(committed)
      }
    }, PINCH_DEBOUNCE_MS)
  }
  useEffect(() => {
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      pinch.current(event.deltaY)
    }
    stage?.addEventListener('wheel', wheel, { passive: false })
    return () => stage?.removeEventListener('wheel', wheel)
  }, [stage])

  // Read each page's words once, when Find is first used.
  const finding = !!query.trim()
  const readDoc = useRef<PDFDocumentProxy>(undefined)
  useEffect(() => {
    if (!doc || !finding || readDoc.current === doc) return
    let active = true
    setReading(true)
    void (async () => {
      const all: (PageText | undefined)[] = []
      for (let i = 1; i <= doc.numPages && active; i++) {
        try {
          const { items } = await (await doc.getPage(i)).getTextContent()
          all.push(pageText(items.filter((item) => 'str' in item)))
        } catch {
          all.push(undefined)
        }
        if (active && (i % 25 === 0 || i === doc.numPages)) setTexts([...all])
      }
      if (!active) return
      readDoc.current = doc
      setReading(false)
    })()
    return () => {
      active = false
      setReading(false)
    }
    // One pass per document, not one per batch or letter.
  }, [doc, finding])
  const [matches, setMatches] = useState(none)
  useEffect(() => {
    const timer = setTimeout(() => setMatches(finding ? pdfMatches(texts, query) : none), 80)
    return () => clearTimeout(timer)
  }, [texts, query, finding])
  useEffect(() => choose(0), [query])
  const current = matches[chosen]
  const aim = useRef<PDFMatch>(undefined)
  useLayoutEffect(() => {
    aim.current = current
    if (!current || !stage) return
    const target = place(current.page + 1)?.getBoundingClientRect(),
      view = stage.getBoundingClientRect()
    // The page scrolls to the words themselves once they are drawn.
    if (target && (target.bottom < view.top || target.top > view.bottom)) show(current.page + 1)
  }, [current, stage])
  const step = (by: number) => {
    if (matches.length) choose((i) => (i + by + matches.length) % matches.length)
  }
  const count = doc?.numPages ?? 0
  const byPage = useMemo(() => {
    const pages = new Map<number, PDFMatch[]>()
    for (const match of matches) {
      const own = pages.get(match.page)
      if (own) own.push(match)
      else pages.set(match.page, [match])
    }
    return pages
  }, [matches])

  if (error) return <Feedback loading={false} error={error} reload={() => retry((n) => n + 1)} />
  if (lock)
    return (
      <form
        className="file-question pdf-lock"
        onSubmit={(e) => {
          e.preventDefault()
          if (!password) return
          lock.answer(password)
          ask(undefined)
        }}
      >
        <label>
          {uiText('This PDF needs a password.')}
          <input
            className="field"
            type="password"
            autoComplete="off"
            autoFocus
            aria-label={uiText('PDF password')}
            value={password}
            onChange={(e) => type(e.target.value)}
          />
        </label>
        <button className="primary" disabled={!password}>
          {uiText('Open')}
        </button>
        {lock.wrong && <p role="alert">{uiText('That password didn’t open this PDF.')}</p>}
      </form>
    )
  return (
    <div className="pdf-view">
      <div className="file-tools">
        <Button
          plain
          icon={ChevronLeft}
          label={uiText('Previous page')}
          disabled={page <= 1}
          onClick={() => show(page - 1)}
        />
        <span className="pdf-count">
          <input
            className="field"
            inputMode="numeric"
            aria-label={uiText('Page')}
            disabled={!doc}
            value={typed ?? (doc ? page : '')}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => typePage(e.target.value)}
            onBlur={() => typePage(undefined)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault()
              const n = pageNumber(e.currentTarget.value, count)
              if (n) show(n)
              typePage(undefined)
            }}
          />
          <span>/ {count || '…'}</span>
        </span>
        <Button
          plain
          icon={ChevronRight}
          label={uiText('Next page')}
          disabled={page >= count}
          onClick={() => show(page + 1)}
        />
        <Button
          plain
          icon={ZoomOut}
          label={uiText('Zoom out')}
          disabled={shownZoom <= pdfZoom.min}
          onClick={() => resize(shownZoom - pdfZoom.step)}
        />
        <button
          className="secondary"
          title={uiText('Fit to window')}
          aria-label={uiText('Fit to window')}
          onClick={() => resize(1)}
        >
          {shownZoom === 1 ? uiText('Fit') : Math.round(shownZoom * 100) + '%'}
        </button>
        <Button
          plain
          icon={ZoomIn}
          label={uiText('Zoom in')}
          disabled={shownZoom >= pdfZoom.max}
          onClick={() => resize(shownZoom + pdfZoom.step)}
        />
        <label className="search-field pdf-find">
          <Search size={15} />
          <input
            data-page-find
            aria-label={uiText('Find in PDF')}
            placeholder={uiText('Find in PDF')}
            spellCheck={false}
            autoComplete="off"
            maxLength={200}
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') {
                e.preventDefault()
                step(e.shiftKey ? -1 : 1)
              } else if (e.key === 'Escape' && query) {
                e.preventDefault()
                e.stopPropagation()
                search('')
              }
            }}
          />
          {finding && (
            <small role="status">
              {matches.length ? chosen + 1 + ' / ' + matches.length : reading ? '…' : '0'}
            </small>
          )}
        </label>
        <Button
          plain
          icon={ChevronUp}
          label={uiText('Previous match')}
          disabled={!matches.length}
          onClick={() => step(-1)}
        />
        <Button
          plain
          icon={ChevronDown}
          label={uiText('Next match')}
          disabled={!matches.length}
          onClick={() => step(1)}
        />
      </div>
      {!doc && <Feedback loading />}
      <div
        className="pdf-stage"
        ref={setStage}
        role="document"
        aria-label={name}
        tabIndex={0}
        onScroll={onScroll}
      >
        {doc &&
          stage &&
          width > 0 &&
          sizes.map((size, i) => (
            <PdfPage
              key={i}
              doc={doc}
              index={i}
              size={size}
              scale={scale}
              pinchRatio={pinchRatio}
              root={stage}
              text={texts[i]}
              matches={byPage.get(i) ?? none}
              current={current?.page === i ? current : undefined}
              aim={aim}
              measured={measured}
              go={go}
            />
          ))}
      </div>
    </div>
  )
}
