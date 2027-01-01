import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowUpRight, BedDouble, ChevronLeft, ChevronRight, ShoppingBag } from 'lucide-react'
import {
  cardPhotos,
  galleryPhotos,
  type CardPhoto,
  type CardPhotoRequest,
  type OrderProduct,
} from '../shared/cardPhotos'
import {
  money,
  priceNumber,
  shoppingLink,
  stockLabel,
  values,
  word,
  words,
  type Card,
} from '../shared/chatCards'
import { uiText } from '../shared/localization'
import { toast } from '../store'
import { usePhotoReads } from '../webReads'
import { Button, Dialog, Spinner } from './ui'
import './cardPhotos.css'

// The window can't load a web picture. Each read goes through the main process, once per picture and size.
const reads = new Map<string, Promise<CardPhoto>>()
function readPhoto(request: CardPhotoRequest) {
  const key = JSON.stringify(request)
  let work = reads.get(key)
  if (!work) {
    work = window.hq.call('cardPhoto', request).catch(() => ({}))
    reads.set(key, work)
    // Main keeps the picture. A missing one may load on a later visit.
    void work.finally(() => setTimeout(() => reads.delete(key), 30_000))
  }
  return work
}
function usePhoto(request: CardPhotoRequest, near = true) {
  const reads = usePhotoReads()
  const key = JSON.stringify(request)
  const [state, show] = useState<{ key: string; photo?: CardPhoto }>()
  useEffect(() => {
    if (!near || !reads) return
    let active = true
    void readPhoto(JSON.parse(key)).then((photo) => {
      if (active) show({ key, photo })
    })
    return () => {
      active = false
    }
  }, [key, near, reads])
  const current = state?.key === key ? state.photo : undefined
  return { ...current, loading: reads && !current }
}
/** Photos load when they are about to be seen, never for a whole chat at once. */
function useNear() {
  const ref = useRef<HTMLSpanElement>(null)
  const [near, reach] = useState(false)
  useEffect(() => {
    if (near || !ref.current) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) reach(true)
      },
      { rootMargin: '200px' },
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [near])
  return { ref, near }
}

export function PhotoTile({
  urls,
  pages = [],
  hotel,
  alt = '',
}: {
  urls: string[]
  pages?: string[]
  hotel?: boolean
  alt?: string
}) {
  const { ref, near } = useNear()
  const photo = usePhoto({ urls, pages }, near)
  const Icon = hotel ? BedDouble : ShoppingBag
  return (
    <span className="card-photo" ref={ref} data-loading={photo.loading || undefined}>
      {photo.data ? (
        <img src={photo.data} alt={alt} draggable={false} />
      ) : (
        <Icon size={20} aria-hidden="true" />
      )}
    </span>
  )
}

const viewPhoto = (index: number, count: number) =>
  uiText('View photo %1 of %2')
    .replace('%1', String(index + 1))
    .replace('%2', String(count))

/** The photo at the head of a product or hotel card. It opens the photos full size. */
export function CardPhotoButton({ card }: { card: Card }) {
  const { urls, pages } = useMemo(() => cardPhotos(card), [card])
  const [open, show] = useState(false)
  const stock = stockLabel(card.data)
  const out = stock === 'Out of stock'
  // Stock comes before the Bot's badge when it can't be bought now, as on iPhone.
  const badge = ['Out of stock', 'Preorder', 'Backordered'].includes(stock)
    ? uiText(stock)
    : word(card.data, 'badge')
  const { ref, near } = useNear()
  const photo = usePhoto({ urls, pages }, near)
  const Icon = card.kind === 'hotel' ? BedDouble : ShoppingBag
  return (
    <>
      <span className="card-photo-lead" ref={ref} data-out={out || undefined}>
        <button
          type="button"
          className="card-photo"
          disabled={!photo.data}
          data-loading={photo.loading || undefined}
          aria-label={
            photo.data || photo.loading
              ? uiText('Photos of %@').replace('%@', () => card.title)
              : uiText('No photo')
          }
          onClick={() => show(true)}
        >
          {photo.data ? (
            <img src={photo.data} alt="" draggable={false} />
          ) : (
            <Icon size={26} aria-hidden="true" />
          )}
        </button>
        {badge && (
          <span className="card-photo-badge ellipsis" title={badge}>
            {badge}
          </span>
        )}
      </span>
      {open && (
        <PhotoGallery title={card.title} {...galleryPhotos(urls, photo.url)} close={() => show(false)} />
      )}
    </>
  )
}

export function PhotoGallery({
  title,
  urls,
  start = 0,
  close,
}: {
  title: string
  urls: string[]
  start?: number
  close: () => void
}) {
  const [index, select] = useState(Math.min(start, Math.max(0, urls.length - 1)))
  const [zoom, zoomTo] = useState(false)
  const url = urls[index]
  const photo = usePhoto(useMemo(() => ({ urls: url ? [url] : [], pages: [], full: true }), [url]))
  const strip = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const step = (by: number) => {
    const next = Math.max(0, Math.min(urls.length - 1, index + by))
    // The button turns off at the end. Arrow keys keep working from the photo.
    if (!next || next === urls.length - 1) stage.current?.focus()
    zoomTo(false)
    select(next)
  }
  useEffect(() => {
    strip.current?.children[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [index])
  function keys(event: KeyboardEvent) {
    if ((event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') || zoom) return
    event.preventDefault()
    event.stopPropagation()
    step(event.key === 'ArrowRight' ? 1 : -1)
  }
  return (
    <Dialog header label={title} className="photo-gallery" onClose={close}>
      <div className="dialog-body" onKeyDown={keys}>
        <div
          className="photo-stage"
          ref={stage}
          data-zoom={zoom || undefined}
          tabIndex={0}
          data-focus
          aria-label={viewPhoto(index, urls.length)}
          onDoubleClick={() => {
            if (photo.data) zoomTo(!zoom)
          }}
        >
          {photo.data ? (
            <img src={photo.data} alt={title + ' ' + (index + 1)} draggable={false} />
          ) : photo.loading ? (
            <Spinner />
          ) : (
            <p className="hint">{uiText('This photo couldn’t be loaded.')}</p>
          )}
        </div>
        <div className="photo-bar">
          {urls.length > 1 && (
            <>
              <Button
                plain
                icon={ChevronLeft}
                label={uiText('Previous photo')}
                disabled={!index}
                onClick={() => step(-1)}
              />
              <span aria-live="polite">
                {uiText('%1 of %2')
                  .replace('%1', String(index + 1))
                  .replace('%2', String(urls.length))}
              </span>
              <Button
                plain
                icon={ChevronRight}
                label={uiText('Next photo')}
                disabled={index === urls.length - 1}
                onClick={() => step(1)}
              />
            </>
          )}
        </div>
        {urls.length > 1 && (
          <div className="photo-strip" ref={strip}>
            {urls.map((item, i) => (
              <button
                type="button"
                key={item}
                aria-label={viewPhoto(i, urls.length)}
                aria-current={i === index || undefined}
                onClick={() => {
                  zoomTo(false)
                  select(i)
                }}
              >
                <PhotoTile urls={[item]} />
              </button>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  )
}

const open = (url: string) => void window.hq.call('external', { url }).catch(toast)

/** What an order's item is: its photos, price and the reasons the Bot gave. Buying stays with the order. */
export function OrderProductPage({
  product,
  order,
  close,
}: {
  product: OrderProduct
  order: Card
  close: () => void
}) {
  const [gallery, view] = useState<number>()
  const d = product.source?.data ?? {}
  const urls = product.urls
  const lead = usePhoto(useMemo(() => ({ urls, pages: product.pages, full: true }), [urls, product.pages]))
  const { urls: photos, start } = galleryPhotos(urls, lead.url)
  const priced = { ...d, currency: product.currency ?? order.data.currency }
  const price = product.quantity > 1 ? '' : money(priced, product.price)
  const was =
    price && (priceNumber(d.was) ?? 0) > (priceNumber(product.price) ?? 0) ? money(priced, d.was) : ''
  const rating = word(d, 'rating'),
    reviews = word(d, 'reviews', 'review_count')
  const facts = [
    rating && '★ ' + rating + (reviews ? ' (' + reviews + ')' : ''),
    stockLabel(d),
    word(d, 'delivery') || word(order.data, 'arrives'),
  ].filter(Boolean)
  const why = words(typeof d.why === 'string' ? [d.why] : d.why),
    caution = words(typeof d.caution === 'string' ? [d.caution] : d.caution)
  const offers = values(d.offers)
    .filter((o) => shoppingLink(o.url))
    .slice(0, 12)
  const specs = values(d.specs)
    .filter((s) => word(s, 'label', 'name') && word(s, 'value'))
    .slice(0, 28)
  const stale = !!price && !!product.time && Date.now() - product.time > 86_400_000
  const brand = word(d, 'brand'),
    badge = word(d, 'badge')
  return (
    <Dialog header label={product.title} className="product-page" onClose={close}>
      <div className="dialog-body">
        <button
          type="button"
          className="product-hero"
          disabled={!lead.data}
          aria-label={uiText('Photos of %@').replace('%@', () => product.title)}
          onClick={() => view(start)}
        >
          {lead.data ? (
            <img src={lead.data} alt="" draggable={false} />
          ) : lead.loading ? (
            <Spinner />
          ) : (
            <ShoppingBag size={34} aria-hidden="true" />
          )}
        </button>
        {photos.length > 1 && (
          <div className="photo-strip">
            {photos.map((item, i) => (
              <button
                type="button"
                key={item}
                aria-label={viewPhoto(i, photos.length)}
                onClick={() => view(i)}
              >
                <PhotoTile urls={[item]} />
              </button>
            ))}
          </div>
        )}
        <div className="product-head">
          {brand && <small>{brand}</small>}
          <h3>{product.title}</h3>
          {(price || badge) && (
            <p className="product-price">
              {price && <strong>{price}</strong>}
              {was && <s>{was}</s>}
              {badge && <span className="card-badge">{badge}</span>}
            </p>
          )}
          {stale && (
            <small>
              {uiText('Price as of %@').replace(
                '%@',
                new Date(product.time!).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
              )}
            </small>
          )}
          {!!facts.length && <p className="hint">{facts.join(' · ')}</p>}
          {!!product.options.length && (
            <p className="hint">{product.options.map((o) => o.name + ': ' + o.value).join(' · ')}</p>
          )}
        </div>
        {!!(why.length + caution.length) && (
          <section>
            <h4>{uiText('Why It Fits')}</h4>
            <ul>
              {why.map((text, i) => (
                <li key={i}>{text}</li>
              ))}
              {caution.map((text, i) => (
                <li key={'c' + i} data-caution>
                  {text}
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h4>{uiText('Where to Buy')}</h4>
          {product.link && !offers.some((o) => shoppingLink(o.url) === product.link) && (
            <button type="button" className="result-link" onClick={() => open(product.link!)}>
              {[product.store, price].filter(Boolean).join(' · ')} <ArrowUpRight size={14} />
            </button>
          )}
          {offers.map((offer, i) => (
            <button
              type="button"
              className="result-link"
              key={i}
              onClick={() => open(shoppingLink(offer.url)!)}
            >
              {[
                word(offer, 'store') || new URL(shoppingLink(offer.url)!).hostname,
                money({ ...d, currency: offer.currency || d.currency }, offer.price),
                stockLabel(offer),
                word(offer, 'delivery'),
              ]
                .filter(Boolean)
                .join(' · ')}
              <ArrowUpRight size={14} />
            </button>
          ))}
        </section>
        {!!specs.length && (
          <section>
            <h4>{uiText('Details')}</h4>
            <dl>
              {specs.map((spec, i) => (
                <div key={i}>
                  <dt>{word(spec, 'label', 'name')}</dt>
                  <dd>{word(spec, 'value')}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </div>
      {gallery !== undefined && (
        <PhotoGallery title={product.title} urls={photos} start={gallery} close={() => view(undefined)} />
      )}
    </Dialog>
  )
}
