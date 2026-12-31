import { SentHistoryStatus } from './SentHistoryStatus'
import { uiText } from '../shared/localization'
import { useShallow } from 'zustand/react/shallow'
import { canCancelQueuedMessage } from '../shared/messages'
import { cancelQueuedMessage } from '../queueActions'
import { isPhoneProposal } from '../shared/phone'
import { openSide } from '../store'
import { openPhone } from './PhoneControls'
import { TileDelivery } from './TileRequests'
import { DismissedQuestion } from './QuestionDismissal'
import { reactToMessage } from '../messageReactions'
import { reactionChips, reactionName, reactionTarget, tapbacks } from '../shared/reactions'
import { UserText } from './DraftTools'
import { useDraftUploads } from '../draftUploads'
import { appendMention, authorHandle } from '../shared/composerReferences'
import { InlineEdit } from './ChangedFiles'
import { VideoThumb } from './MediaPlayer'
import { VideoCard } from './VideoCard'
import { InlineAttachment } from './InlineAttachment'
import { FencedPage } from './InlinePage'
import { htmlDocument, pageReply } from '../shared/inlinePage'
import { HistoryImage } from './HistoryImage'
import { replyParts } from '../shared/mediaText'
import { ReplyImage } from './ReplyImage'
import { CachedPicture } from './CachedPicture'
import { PageCaption, useFoldedPage } from './PageCard'
import { messagePins } from './ArtifactPins'
import { linkMenu } from './linkMenu'
import { selectionWords } from './selectionMenu'
import { savePrompt } from './savePrompt'
import { useUpdateMenu } from './updateMenu'
import { linkTarget } from '../shared/linkTarget'
import { LinkChip } from './LinkChip'
import { ChatTable } from './ChatTable'
import { CodeBlock, WritingContext } from './CodeBlock'
import { LongText } from './LongText'
import { MarkdownAlert } from './MarkdownAlert'
import { remarkAlerts } from '../shared/markdownAlerts'
import { Diagram, DiagramMarkdown } from './Diagram'
import { extractMath } from '../shared/tex'
import { previewWords, streamMarkdown } from './streamMarkdown'
import {
  createContext,
  useContext,
  lazy,
  Suspense,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  isValidElement,
} from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { gatewayScope } from '../sessionReads'
import { remarkSessionReferences, sessionReference } from '../shared/sessionReference'
import {
  AtSign,
  Bookmark,
  BookmarkCheck,
  BookmarkPlus,
  Check,
  ChevronDown,
  CircleAlert,
  CircleStop,
  Clipboard,
  Copy,
  File,
  FileImage,
  FileText,
  Folder,
  Forward,
  GitBranch,
  History,
  MessageSquareReply,
  Mic,
  MoreHorizontal,
  Pencil,
  Reply,
  RotateCcw,
  Share,
  Search,
  SmilePlus,
  Volume2,
  VolumeX,
  X,
  RotateCw,
} from 'lucide-react'
import { shareMessage } from '../shared/transcript'
import { FallbackFix, FallbackNote, fallbackRow } from './ModelFallback'
import { reportReply } from './ReportReply'
import { Button, Dialog, Menu, menuGroups, anchor, copy, Spinner, type MenuPoint, type Action } from './ui'
import {
  canEditDraft,
  checkFailed,
  discardFailed,
  removeFailedFile,
  editFailed,
  findInChat,
  get,
  libraryKey,
  loadChat,
  openAgent,
  openWebLink,
  set,
  shareText,
  pref,
  selectBot,
  send,
  setDraft,
  showFile,
  toast,
  update,
  useHQ,
} from '../store'
import { Markers, usePlacements } from './Threads'
import type { Placement } from './historyData'
import { startThread, mainFor } from '../sideThreads'
import { NotSent } from './NotSent'
import { WithdrawSend } from './WithdrawSend'
import { clawLook, isHQ } from '../shared/availability'
import type { Attachment, Message } from '../shared/types'
import { onlyThought, workSummary } from '../shared/chat-steps'
import { StepDisclosure, CopySteps } from './ToolOutput'
import { attachmentOf, fileLinks, linkedPath, localLink } from '../shared/messages'
import { isPicture } from '../shared/pictures'
import { string } from '../shared/identity'
import { newestReply, ownMessage, turnBoundary, type TurnAction } from '../shared/sessionTurns'
import { turnTime } from '../shared/turnTime'
import { turnSeconds } from '../turnMarks'
import { ReviseTurn } from './ReviseTurn'
import { branchChat } from '../sessionActions'
import { memoAsText, memoFallback } from '../shared/voiceMemo'
import { GBrainCitation, GBrainSave, privateBrainChat } from './GBrainChat'
import { MemoPlayer } from './VoiceMemo'
import { ExpiredRule } from './ExpiredRule'
import { speak, stopSpeaking } from '../voice'
import { dropWaitingReply } from '../replyReader'
import { useReadAloud } from '../readAloud'

const selectionReleaseListeners = new Set<() => void>()
function handleSelectionRelease() {
  for (const listener of [...selectionReleaseListeners]) listener()
}
function subscribeSelectionRelease(listener: () => void) {
  if (selectionReleaseListeners.size === 0) {
    document.addEventListener('hq-selection-release', handleSelectionRelease)
  }
  selectionReleaseListeners.add(listener)
  return () => {
    selectionReleaseListeners.delete(listener)
    if (selectionReleaseListeners.size === 0) {
      document.removeEventListener('hq-selection-release', handleSelectionRelease)
    }
  }
}

export type ChatBubbleContextValue = {
  key: string
  profile: string
  sid?: string
  shelf: string
  claw: boolean
  online: boolean
  hostReadOnly: boolean
  readOnly: boolean
  canShare: boolean
  showThought: boolean
  keepSteps: boolean
  find: boolean
  language: string
  tz: string
  canSide: boolean
  canReactThread: boolean
  lastUserRowId?: string
  lastAssistantRowId?: string
  speaker?: string
  child: boolean
  favoriteIds: ReadonlySet<string>
  newestReplyId?: string
  newestTook?: string
  newestCanRegenerate: boolean
  cancelableQueuedRuns: ReadonlySet<string>
}
export const ChatBubbleContext = createContext<ChatBubbleContextValue | undefined>(undefined)

const textOf = (node: ReactNode): string =>
  Array.isArray(node)
    ? node.map(textOf).join('')
    : isValidElement<{ children: ReactNode }>(node)
      ? textOf(node.props.children)
      : String(node ?? '')
const FileContext = createContext<{ key: string; sid?: string; m: Message } | undefined>(undefined)
function useOpenLink() {
  const context = useContext(FileContext)
  return (url: string) => {
    if (/^https?:\/\//i.test(url)) openWebLink(url)
    else if (url.startsWith('#')) document.getElementById(url.slice(1))?.scrollIntoView()
    else if (localLink(url)) {
      try {
        const file = attachmentOf(linkedPath(url)!)
        const related = context ? [...(context.m.files ?? []), ...fileLinks(context.m.text)] : undefined
        showFile(file, undefined, context?.key, related)
      } catch {
        toast(uiText('Invalid file path'))
      }
    } else toast(uiText('Only web links and local attachments can be opened.'))
  }
}

export function codeBlock(children: ReactNode) {
  const code = isValidElement<{ className?: string }>(children) ? children.props.className : ''
  const language = code?.replace('language-', '') || ''
  const text = textOf(children).replace(/\n$/, '')
  return { language, text, source: <CodeBlock language={language} text={text} /> }
}

// Text that is only shown can format itself and copy code. Never install the active
// gateway's link previews, file viewer, phone proposals or share controls here.
const displayOnly: Components = {
  a: ({ children }) => <>{children}</>,
  img: ({ alt }) => <>{alt || uiText('Image unavailable')}</>,
  blockquote: MarkdownAlert,
  table: ({ children }) => (
    <div className="table-scroll">
      <table>{children}</table>
    </div>
  ),
  pre: ({ children }) => codeBlock(children).source,
}
// A chat on another gateway can open only the web, and the files that arrived
// in it. Its own reader supplies them. Never look a path up on this gateway.
export type LinkedReply = { file: (path: string) => (() => void) | undefined; settled: boolean }
export const LinkedReplyContext = createContext<LinkedReply | undefined>(undefined)
const linked: Components = {
  a: function LinkedLink({ href, children, title }) {
    const reply = useContext(LinkedReplyContext)
    const link = linkTarget(href)
    if (link?.kind === 'web')
      return (
        <a
          href={link.value}
          title={title}
          onClick={(e) => {
            e.preventDefault()
            openWebLink(link.value)
          }}
        >
          {children}
        </a>
      )
    const open = link && reply?.file(link.value)
    return open ? (
      <button className="link" onClick={open}>
        {children}
      </button>
    ) : (
      <>{children}</>
    )
  },
  img: function LinkedImage({ src, alt }) {
    const reply = useContext(LinkedReplyContext)
    const link = linkTarget(string(src))
    const open = link?.kind === 'file' ? reply?.file(link.value) : undefined
    if (!open) return <>{alt || uiText('Image unavailable')}</>
    return (
      <button className="inline-image" onClick={open}>
        <FileImage size={15} />
        {alt || uiText('View image')}
      </button>
    )
  },
  blockquote: MarkdownAlert,
  table: ({ children }) => <ChatTable>{children}</ChatTable>,
  pre: function LinkedCode({ children, node }) {
    const { language, text, source } = codeBlock(children)
    const reply = useContext(LinkedReplyContext)
    if (language.toLowerCase() === 'html' && reply?.settled && htmlDocument(text))
      return <FencedPage html={text} source={source} />
    if (language.toLowerCase() !== 'mermaid') return source
    return (
      <Diagram
        text={text}
        source={source}
        start={node?.position?.start.offset}
        end={node?.position?.end.offset}
      />
    )
  },
}
let linkRequest = 0
const md: Components = {
  p: ({ children, node }) => {
    const first = node?.children.length === 1 ? node.children[0] : undefined
    const href = first?.type === 'element' && first.tagName === 'a' ? first.properties.href : undefined
    return (
      <>
        <p>{children}</p>
        {typeof href === 'string' && /^https?:/i.test(href) && textOf(children) === href && (
          <LinkChip href={href} />
        )}
      </>
    )
  },
  a: function MarkdownLink({ href, children, title }) {
    const openLink = useOpenLink()
    const chat = useContext(FileContext)
    if (href?.startsWith('#session/')) {
      const ref = sessionReference(href)
      if (!ref || chat?.m.role !== 'assistant' || chat.m.pending) return <>{children}</>
      return (
        <a
          href={ref.href}
          title={title}
          onClick={async (e) => {
            e.preventDefault()
            const state = get()
            const source = state.threads[chat.key]
            if (
              !source ||
              source.sid !== chat.sid ||
              (state.key !== chat.key && state.reply?.key !== chat.key) ||
              state.host?.engine === 'openclaw' ||
              state.status !== 'online'
            )
              return toast('Open the original chat online to follow this link.')
            const profile = ref.profile ?? source.profile
            const bot = state.bots.find((bot) => bot.id === profile && !bot.members)
            if (!bot) return toast('This Bot isn’t available on this gateway.')
            if (state.recording) return toast(uiText('Finish recording before switching chats.'))
            const link = e.currentTarget
            const request = ++linkRequest
            const scope = gatewayScope(state.host, state.gatewayTabs?.id)
            const verified = await window.hq
              .call('verifySession', { profile, sid: ref.sid })
              .catch(() => false)
            const now = get()
            if (
              request !== linkRequest ||
              !link.isConnected ||
              now.key !== state.key ||
              now.reply?.key !== state.reply?.key ||
              now.threads[chat.key]?.sid !== chat.sid ||
              now.workspace ||
              now.manage ||
              now.modal ||
              now.gatewayOpen ||
              now.noChat ||
              scope !== gatewayScope(now.host, now.gatewayTabs?.id)
            )
              return
            if (!verified || now.status !== 'online' || !now.bots.some((b) => b.id === profile && !b.members))
              return toast('Couldn’t verify this chat on the gateway. Try the link again.')
            if (now.recording) return toast(uiText('Finish recording before switching chats.'))
            void selectBot(profile, ref.sid)
          }}
        >
          {children}
        </a>
      )
    }
    if (href && isPhoneProposal(href)) {
      if (chat?.m.role !== 'assistant') return <>{children}</>
      return (
        <button className="link phone-proposal" onClick={() => openPhone(chat.key, href)}>
          {uiText('Review call ·')} {children}
        </button>
      )
    }
    if (href?.startsWith('#gbrain/')) {
      if (chat?.m.role !== 'assistant') return <>{children}</>
      return (
        <GBrainCitation href={href} chatKey={chat.key}>
          {children}
        </GBrainCitation>
      )
    }
    if (!href) return <>{children}</>
    return (
      <a
        href={href}
        onClick={(e) => {
          e.preventDefault()
          if (href) openLink(href)
        }}
      >
        {children}
      </a>
    )
  },
  img: function MarkdownImage({ src, alt }) {
    const openLink = useOpenLink()
    if (!src) return <>{alt || uiText('Image unavailable')}</>
    return (
      <button className="inline-image" data-link={string(src)} onClick={() => openLink(string(src))}>
        <FileImage size={15} />
        {alt || uiText('View image')}
      </button>
    )
  },
  blockquote: MarkdownAlert,
  table: ({ children }) => <ChatTable>{children}</ChatTable>,
  pre: function ReplyCode({ children, node }) {
    const { language, text, source } = codeBlock(children)
    const chat = useContext(FileContext)
    if (language.toLowerCase() === 'html' && chat && pageReply(chat.m) && htmlDocument(text))
      return <FencedPage key={JSON.stringify([chat.key, chat.sid, chat.m.id])} html={text} source={source} />
    if (language.toLowerCase() !== 'mermaid') return source
    return (
      <Diagram
        text={text}
        source={source}
        start={node?.position?.start.offset}
        end={node?.position?.end.offset}
      />
    )
  },
}
const plugins = [remarkGfm, remarkAlerts]
const FormulaView = lazy(() => import('./FormulaView'))
const SignInLinks = lazy(() => import('./SignInLinks').then((m) => ({ default: m.SignInLinks })))
const sessionPlugins = [...plugins, remarkSessionReferences]
type MarkdownProps = { text: string; inert?: boolean | 'linked'; sessionLinks?: boolean }
const MarkdownBodyView = memo(function MarkdownBodyView({
  text,
  inert,
  sessionLinks,
  claw,
}: MarkdownProps & { claw: boolean }) {
  const prepared = useMemo(() => extractMath(text), [text])
  const sessions = sessionLinks && !claw && !inert
  const base = inert === 'linked' ? linked : inert ? displayOnly : md
  const components: Components = useMemo(
    () =>
      prepared.formulas.size
        ? {
            ...base,
            code: ({ children, ...rest }) => {
              const value = prepared.formulas.get(textOf(children))
              if (!value) return <code className={rest.className}>{children}</code>
              return (
                <Suspense fallback={<code>{value.source}</code>}>
                  <FormulaView value={value} />
                </Suspense>
              )
            },
          }
        : base,
    [prepared, base],
  )
  return (
    <DiagramMarkdown value={prepared.text}>
      <Markdown
        components={components}
        remarkPlugins={sessions && text.includes('@session:') ? sessionPlugins : plugins}
        urlTransform={
          inert === 'linked'
            ? (url) => (linkTarget(url) ? url : '')
            : inert
              ? () => ''
              : (url, property) => {
                  if (url.startsWith('#session/') || url.startsWith('@session:'))
                    return sessions && property === 'href' ? (sessionReference(url)?.href ?? '') : ''
                  return (!claw && property === 'href' && isPhoneProposal(url)) ||
                    /^(?:https?:\/\/|#)/i.test(url) ||
                    (!claw && localLink(url))
                    ? url
                    : ''
                }
        }
      >
        {prepared.text}
      </Markdown>
    </DiagramMarkdown>
  )
})
function StandaloneMarkdownBody({ text, inert, sessionLinks }: MarkdownProps) {
  const claw = useHQ((s) => !inert && s.host?.engine === 'openclaw')
  return <MarkdownBodyView text={text} inert={inert} sessionLinks={sessionLinks} claw={claw} />
}
export const MarkdownBody = memo(function MarkdownBody({ text, inert, sessionLinks }: MarkdownProps) {
  const ctx = useContext(ChatBubbleContext)
  if (inert) return <MarkdownBodyView text={text} inert={inert} sessionLinks={sessionLinks} claw={false} />
  if (ctx) return <MarkdownBodyView text={text} inert={inert} sessionLinks={sessionLinks} claw={ctx.claw} />
  return <StandaloneMarkdownBody text={text} inert={inert} sessionLinks={sessionLinks} />
})

// Keep the changing tail inert and escaped. Only public Message.text reaches
// this component. Never render from a segment buffer or retain a revised tail.
export const StreamingMarkdown = memo(function StreamingMarkdown({ text, inert }: MarkdownProps) {
  const previous = useRef<ReturnType<typeof streamMarkdown> | undefined>(undefined)
  const preview = streamMarkdown(text, previous.current)
  useLayoutEffect(() => {
    previous.current = preview
  }, [preview])
  const settled = useMemo(
    () => preview.blocks.map((block) => <MarkdownBody key={block.start} text={block.text} inert={inert} />),
    [preview.blocks, inert],
  )
  const tail = text.slice(preview.start)
  const revision = useMemo(() => Symbol(), [tail])
  const [paused, pause] = useState<symbol>()
  useEffect(() => {
    if (!tail) return
    const timer = setTimeout(() => {
      if(!document.querySelector('.message[data-selection-held]'))pause(revision)
    }, 180)
    return () => clearTimeout(timer)
  }, [tail, revision])
  let changing: ReactNode
  const words = useMemo(() => (preview.fence ? undefined : previewWords(tail)), [tail, preview.fence])
  if (tail && revision === paused && !words?.partial) changing = <MarkdownBody text={tail} inert={inert} />
  else if (preview.fence) {
    changing = (
      <div className="code-block">
        <pre>
          <code>{tail.slice(tail.indexOf('\n') + 1)}</code>
        </pre>
      </div>
    )
  } else if (tail) {
    changing = <p>{words?.words}</p>
  }
  return (
    <WritingContext.Provider value>
      {settled}
      {changing}
    </WritingContext.Provider>
  )
})

export const formatBytes = (bytes: number) =>
  bytes > 1048576
    ? (bytes / 1048576).toFixed(1) + ' MB'
    : bytes > 1024
      ? Math.ceil(bytes / 1024) + ' KB'
      : bytes + ' B'
type FileChipProps = {
  file: Attachment
  remove?: () => void
  repair?: () => void
  preview?: () => void
  chatKey?: string
  related?: Attachment[]
  reply?: string
  failed?: { retry: () => void; remove: () => void }
  card?: 'ready' | 'building'
  message?: string
  building?: boolean
}
function FileChipView({
  file: source,
  remove,
  repair,
  preview,
  chatKey,
  related,
  reply,
  failed,
  card,
  message,
  building,
  unavailable,
}: FileChipProps & { unavailable: boolean }) {
  // A file in a draft can already be on its way.
  const ahead = useDraftUploads((s) => (remove ? s[source.id] : undefined))
  const file = ahead ? { ...source, ...ahead } : source
  const folded = useFoldedPage(file, chatKey, message)
  const open = () => showFile(file, undefined, chatKey, related)
  if (file.memo && !repair) return <MemoPlayer file={file} chatKey={chatKey} open={open} remove={remove} />
  const page = file.mime === 'text/html'
  if (!remove && !reply && chatKey && file.thumbnail && !file.cached)
    return (
      <HistoryImage
        key={chatKey + ':' + file.id}
        ticket={file.thumbnail}
        name={file.name}
        path={file.path}
        open={open}
      />
    )
  const uploading = file.upload === 'uploading' || file.upload === 'waiting'
  const state =
    file.upload === 'failed'
      ? uiText('Upload failed')
      : file.upload === 'waiting'
        ? uiText('Waiting')
        : file.uploadPercent === undefined
          ? uiText('Uploading…')
          : uiText('Uploading %@%').replace('%@', () => String(file.uploadPercent))
  if (!remove && file.url && file.mime.startsWith('image/') && file.upload !== 'failed')
    return (
      <>
        <button className="photo-tile" data-link={file.path} onClick={open} aria-label={'Open ' + file.name}>
          <img src={file.url} alt={file.name} loading="lazy" />
        </button>
        {uploading && (
          <small role="status" className="photo-status">
            {state}
          </small>
        )}
      </>
    )
  const Icon = isPicture(file)
    ? FileImage
    : file.mime === 'inode/directory'
      ? Folder
      : file.mime === 'application/octet-stream'
        ? File
        : FileText
  const chip = (
    <div
      className={'file-chip' + (page && !remove ? ' generated-page' : '')}
      data-link={remove || file.cached || file.missing ? undefined : file.path}
    >
      <button
        disabled={file.cached}
        onClick={repair ?? preview ?? open}
        aria-label={repair ? 'Choose ' + file.name + ' again' : preview ? 'Review ' + file.name : undefined}
      >
        {file.url ? (
          <img src={file.url} alt="" />
        ) : file.mime.startsWith('video/') ? (
          <VideoThumb file={file} />
        ) : (
          <Icon size={21} />
        )}
        {page && !remove && !file.missing && !file.cached && !file.upload ? (
          <PageCaption file={file} chatKey={chatKey} folded={folded} building={building} />
        ) : (
          <span>
            <strong>{file.name}</strong>
            {file.missing ? (
              <small>{repair ? uiText('Missing · Choose again') : 'Unavailable · Remove'}</small>
            ) : file.cached ? (
              <small>{unavailable ? uiText('Preview unavailable') : uiText('Reconnect to open')}</small>
            ) : file.upload && file.upload !== 'uploaded' ? (
              <small role="status">{state}</small>
            ) : (
              file.bytes > 0 && <small>{formatBytes(file.bytes)}</small>
            )}
          </span>
        )}
      </button>
      {file.upload === 'failed' && failed && (
        <>
          <Button
            plain
            icon={RotateCw}
            label={uiText('Try again') + ' · ' + file.name}
            size={14}
            onClick={failed.retry}
          />
          <Button plain icon={X} label={'Remove ' + file.name} size={14} onClick={failed.remove} />
        </>
      )}
      {ahead?.upload === 'failed' && (
        <Button
          plain
          icon={RotateCw}
          label={uiText('Try again') + ' · ' + file.name}
          size={14}
          onClick={() => void window.hq.call('draftUpload', { id: file.id }).catch(toast)}
        />
      )}
      {remove && <Button plain icon={X} label={'Remove ' + file.name} size={14} onClick={remove} />}
    </div>
  )
  if (file.cached && !remove && file.mime.startsWith('image/') && file.id.startsWith('cached:path:/'))
    return (
      <CachedPicture key={file.id} file={file} chatKey={chatKey}>
        {chip}
      </CachedPicture>
    )
  if (
    reply &&
    chatKey &&
    file.path &&
    file.id.startsWith('path:') &&
    file.mime.startsWith('image/') &&
    !file.cached &&
    !file.missing &&
    !file.upload
  )
    return (
      <ReplyImage file={file} chatKey={chatKey} message={reply} related={related}>
        {chip}
      </ReplyImage>
    )
  if (card && chatKey && !file.upload && file.mime.startsWith('video/'))
    return (
      <VideoCard file={file} chatKey={chatKey} related={related} building={card === 'building'}>
        {chip}
      </VideoCard>
    )
  return related && chatKey && !remove && !file.upload && (page || /^(video|audio)\//.test(file.mime)) ? (
    <InlineAttachment key={chatKey} file={file} chatKey={chatKey} reply={reply} folded={folded}>
      {chip}
    </InlineAttachment>
  ) : (
    chip
  )
}
function StandaloneFileChip(props: FileChipProps) {
  const unavailable = useHQ((s) => s.host?.engine === 'openclaw' && s.status === 'online')
  return <FileChipView {...props} unavailable={unavailable} />
}
export function FileChip(props: FileChipProps) {
  const ctx = useContext(ChatBubbleContext)
  if (ctx) return <FileChipView {...props} unavailable={ctx.claw && ctx.online} />
  if (!props.file.cached) return <FileChipView {...props} unavailable={false} />
  return <StandaloneFileChip {...props} />
}
// Draw each delivered file where the Bot put it, between the words around it.
function ReplyBody({ m, chatKey }: { m: Message; chatKey: string }) {
  const root=useRef<HTMLDivElement>(null)
  const saved=useRef(m)
  const newest=useRef(m)
  newest.current=m
  const [,refresh]=useState(0)
  const message=root.current?.closest('.message')
  const held=message?.hasAttribute('data-selection-held')
  if(!held)saved.current=m
  m=saved.current
  useEffect(() => {
    return subscribeSelectionRelease(() => {
      if (saved.current !== newest.current) refresh((n) => n + 1)
    })
  }, [])
  const parts = useMemo(() => replyParts(m.text, m.files), [m.text, m.files])
  const related = useMemo(
    () => (m.files?.length ? parts.flatMap((part) => part.files ?? []) : undefined),
    [parts, m.files],
  )
  if (!parts.length) return null
  return (
    <div className="markdown" ref={root}>
      {parts.map((part, i) => {
        if (part.files)
          return part.files.map((file, j) => (
            <FileChip
              file={file}
              key={file.id + j}
              chatKey={chatKey}
              related={related}
              card={m.pending ? 'building' : 'ready'}
              message={m.id}
              building={m.pending}
              reply={m.pending || (file.mime === 'text/html' && !pageReply(m)) ? undefined : m.id}
            />
          ))
        const Body = m.pending && i === parts.length - 1 ? StreamingMarkdown : MarkdownBody
        return (
          <Body
            key={i}
            text={part.text}
            sessionLinks={
              m.role === 'assistant' &&
              !m.pending &&
              !m.author &&
              !m.protectedTurn &&
              !chatKey.startsWith('room:')
            }
          />
        )
      })}
    </div>
  )
}
export function ToolStatus({ call, size }: { call: Message; size: number }) {
  if (call.pending) return <Spinner size={size} />
  if (call.outcomeUnknown)
    return <CircleAlert aria-label={uiText('Outcome unknown')} size={size} className="outcome-unknown" />
  if (call.toolFailed) return <CircleAlert aria-label={uiText('Failed')} size={size} className="danger" />
  if (call.stopped) return <CircleStop aria-label={uiText('Stopped')} size={size} />
  if (call.outcomeUnavailable)
    return <CircleAlert aria-label={uiText('Result unavailable')} size={size} className="muted" />
  return <Check aria-label={uiText('Finished')} size={size} />
}
const timeFormats = new Map<string, Intl.DateTimeFormat>()
export function formatClock(time: number, language: string, timeZone: string, date = false) {
  const id = `${language}|${timeZone}|${date}`
  let fmt = timeFormats.get(id)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(language || undefined, {
      ...(date && { month: 'short', day: 'numeric' }),
      hour: 'numeric',
      minute: '2-digit',
      timeZone: timeZone || undefined,
    })
    timeFormats.set(id, fmt)
  }
  return fmt.format(time)
}

type ToolGroupProps = {
  rows?: Message[]
  row?: Message
  notes?: Message[]
  indicator?: ReactNode
  live?: boolean
}
const ToolGroupView = memo(function ToolGroupView({
  rows,
  row,
  notes,
  indicator,
  live,
  keep,
  find,
}: ToolGroupProps & { keep: boolean; find: boolean }) {
  const list = useMemo(() => rows ?? (row ? [row] : []), [rows, row])
  const [revealed, show] = useState(false)
  const [open, setOpen] = useState(false)
  if (!list.length) return null
  if (
    !live &&
    !keep &&
    !revealed &&
    !indicator &&
    !list.some((item) => item.pending || item.toolFailed || item.stopped)
  )
    return (
      <button type="button" className="reveal-steps" data-mid={list[0].id} onClick={() => show(true)}>
        {uiText('Show')} {list.length} tool {list.length === 1 ? 'call' : 'calls'}
      </button>
    )
  const first = list[0],
    last = list.at(-1)!
  const active = list.findLast((item) => item.pending)
  const status = active ?? list.find((item) => item.toolFailed || item.stopped) ?? last
  const mounted = open || find || (list.length <= 4 && list.some((item) => item.toolFailed || item.stopped))
  return (
    <details
      className={indicator ? 'tool-group live-steps' : 'tool-group'}
      data-mid={first.id}
      data-keep-history={revealed || undefined}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className={indicator ? 'working-indicator' : undefined}>
        {indicator ?? (
          <>
            <ToolStatus call={status} size={13} />
            <span>{uiText(active?.text || workSummary(list))}</span>
          </>
        )}
        <ChevronDown size={13} />
      </summary>
      {mounted && (
        <div>
          {notes?.map((m) => (
            <p className="step-note" key={m.id} data-mid={m.id}>
              {m.text}
            </p>
          ))}
          {!live && !active && <CopySteps rows={list} notes={notes} />}
          {list.map((m) => (
            <div key={m.id}>
              <StepDisclosure call={m} />
              <InlineEdit message={m} />
            </div>
          ))}
        </div>
      )}
    </details>
  )
})
function StandaloneToolGroup(props: ToolGroupProps) {
  const keep = useHQ((s) => s.prefs.keepSteps)
  const find = useHQ((s) => !!s.find)
  return <ToolGroupView {...props} keep={keep} find={find} />
}
export const ToolGroup = memo(function ToolGroup(props: ToolGroupProps) {
  const ctx = useContext(ChatBubbleContext)
  if (ctx) return <ToolGroupView {...props} keep={ctx.keepSteps} find={ctx.find} />
  return <StandaloneToolGroup {...props} />
})
let childCache:
  { profile: string; sid: string; replyLinks: unknown; botThreads: unknown; result: boolean } | undefined
export function isChildThread(
  thread: Parameters<typeof mainFor>[0] | undefined,
  replyLinks: unknown,
  botThreads: unknown,
) {
  if (!thread?.sid) return false
  if (
    childCache &&
    childCache.profile === thread.profile &&
    childCache.sid === thread.sid &&
    childCache.replyLinks === replyLinks &&
    childCache.botThreads === botThreads
  ) {
    return childCache.result
  }
  const result = !!mainFor(thread)
  childCache = { profile: thread.profile, sid: thread.sid, replyLinks, botThreads, result }
  return result
}

function DeliveryRetry({ chatKey, id, missing }: { chatKey: string; id: string; missing: boolean }) {
  const [state, change] = useState<'checking' | 'review' | 'uncertain'>()
  const [hold, wait] = useState<{ until: number; retry: boolean; scope: string }>()
  const scope = useHQ((s) => gatewayScope(s.host, s.gatewayTabs?.id))
  const ready = useHQ(
    (s) => s.status === 'online' && !s.threads[chatKey]?.loading && !s.threads[chatKey]?.cachedAt,
  )
  const pending = useRef(0)
  useLayoutEffect(() => {
    change(undefined)
    return () => {
      pending.current++
    }
  }, [scope])
  async function check(retry = false, until = Date.now() + 120_000) {
    if (!ready) return wait({ until, retry, scope })
    const stamp = ++pending.current
    change('checking')
    const found = await checkFailed(id, chatKey)
    if (pending.current !== stamp || scope !== gatewayScope(get().host, get().gatewayTabs?.id)) return
    change(found === false ? 'review' : found === 'unknown' ? 'uncertain' : undefined)
    const now = get(),
      chat = now.threads[chatKey]
    if (
      !retry ||
      found !== false ||
      missing ||
      Date.now() >= until ||
      (now.key !== chatKey && now.reply?.key !== chatKey) ||
      now.modal ||
      now.workspace ||
      now.recording ||
      now.gatewayOpen ||
      now.host?.readOnly ||
      now.status !== 'online' ||
      chat?.running ||
      chat?.submitting ||
      scope !== gatewayScope(now.host, now.gatewayTabs?.id)
    )
      return
    change(undefined)
    void send(undefined, false, id, chatKey)
  }
  useEffect(() => {
    if (!hold) return
    if (hold.scope !== scope) {
      wait(undefined)
      return
    }
    const remaining = hold.until - Date.now()
    if (remaining <= 0 || !ready) {
      const timer = setTimeout(
        () => {
          wait(undefined)
          toast('The connection didn’t return in time. Nothing was sent.')
        },
        Math.max(0, remaining),
      )
      return () => clearTimeout(timer)
    }
    wait(undefined)
    void check(hold.retry, hold.until)
  }, [hold, ready, scope])
  if (hold)
    return (
      <>
        <span role="status">
          {hold.retry ? 'Waiting to send again' : 'Waiting to check delivery'} · Up to 2 minutes
        </span>
        <button onClick={() => wait(undefined)}>{uiText('Cancel')}</button>
      </>
    )
  return (
    <>
      <button disabled={state === 'checking'} onClick={() => void check()}>
        {state === 'checking' ? uiText('Checking…') : uiText('Check delivery')}
      </button>
      {state === 'review' && <span>{uiText('Still unconfirmed. Check the chat before sending again.')}</span>}
      {state === 'uncertain' && (
        <span role="alert">
          {uiText('Couldn’t verify delivery. Sending again may duplicate the message.')}
        </span>
      )}
      {missing ? (
        <span>{uiText('Edit to replace missing files.')}</span>
      ) : (
        (state === 'review' || state === 'uncertain' || (!ready && !state)) && (
          <button
            onClick={() => {
              if (!ready) return void check(true)
              change(undefined)
              void send(undefined, false, id, chatKey)
            }}
          >
            {state === 'uncertain' ? 'Send anyway' : uiText('Send again')}
          </button>
        )
      )}
    </>
  )
}

function UpdateBubble({
  m,
  profile,
  keyName,
  chatKey,
  focus,
  find,
}: {
  m: Message
  profile: string
  keyName: string
  chatKey?: string
  focus: boolean
  find: boolean
}) {
  const updateMenu = useUpdateMenu(m, profile, keyName)
  const forceOpen = !!(m.update?.question || focus)
  const [open, setOpen] = useState(forceOpen)
  const prevForceOpen = useRef(forceOpen)
  useEffect(() => {
    if (forceOpen && !prevForceOpen.current) setOpen(true)
    prevForceOpen.current = forceOpen
  }, [forceOpen])
  return (
    <>
      <details
        data-mid={m.id}
        className="chat-update"
        open={open}
        onToggle={(e) => setOpen(e.currentTarget.open)}
        {...updateMenu.row}
      >
        <summary>
          <ChevronDown size={14} />
          <span title={m.update!.title}>{m.update!.title}</span>
        </summary>
        {(open || find) && (
          <div className="markdown">
            {m.update!.kind === 'command' ? <pre>{m.text}</pre> : <MarkdownBody text={m.text} />}
            <button className="copy-steps" onClick={() => void copy(m.text)}>
              <Copy size={13} />
              {uiText('Copy update')}
            </button>
            <FallbackFix notice={m.fallback?.notice} profile={profile} linked={!!chatKey} />
          </div>
        )}
      </details>
      {updateMenu.node}
    </>
  )
}

function NoteResultBubble({
  m,
  profile,
  keyName,
  focus,
  find,
}: {
  m: Message
  profile: string
  keyName: string
  focus: boolean
  find: boolean
}) {
  const updateMenu = useUpdateMenu(m, profile, keyName)
  const [open, setOpen] = useState(focus)
  const prevFocus = useRef(focus)
  useEffect(() => {
    if (focus && !prevFocus.current) setOpen(true)
    prevFocus.current = focus
  }, [focus])
  return (
    <>
      <details
        className="chat-update"
        open={open}
        data-mid={m.id}
        onToggle={(e) => setOpen(e.currentTarget.open)}
        {...updateMenu.row}
      >
        <summary>
          <ChevronDown size={14} />
          {m.protectedTurn ? uiText(m.text) : m.text}
        </summary>
        {(open || find || m.protectedTurn) && (
          <div className="markdown">
            {m.protectedTurn ? (
              <div style={{ whiteSpace: 'pre-wrap' }}>{m.result}</div>
            ) : (
              <MarkdownBody text={m.result!} />
            )}{' '}
          </div>
        )}
      </details>
      {updateMenu.node}
    </>
  )
}

type BubbleProps = {
  m: Message
  join: boolean
  focus: boolean
  chatKey?: string
  markers?: Placement[]
  fold?: { count: number; expanded: boolean; toggle: () => void }
}
type ResolvedBubbleState = {
  newest: boolean
  took?: string
  canRegenerate: boolean
  canShare: boolean
  showThought: boolean
  profile: string
  key: string
  hostReadOnly: boolean
  readOnly: boolean
  sid?: string
  canCancelQueued: boolean
  canSide: boolean
  allowReaction: boolean
  speaker?: string
  child: boolean
  shelf: string
  saved: boolean
  language: string
  tz: string
  find: boolean
}

function canReactFromContext(m: Message, ctx: ChatBubbleContextValue) {
  if (
    !ctx.canReactThread ||
    m.delivery ||
    m.decision ||
    m.pending ||
    (m.role !== 'assistant' && m.role !== 'user')
  )
    return false
  const target = m.reactionRow ?? (m.id.startsWith('row:') ? Number(m.id.slice(4)) : 0)
  if (Number.isSafeInteger(target) && target > 0) return true
  return m.role === 'assistant' ? m.id === ctx.lastAssistantRowId : m.id === ctx.lastUserRowId
}

function BubbleFromContext(props: BubbleProps & { ctx: ChatBubbleContextValue }) {
  const { m: source, chatKey, ctx } = props
  const m = useMemo(() => memoAsText(source), [source])
  const inThread = !!chatKey
  const newest = source.role === 'assistant' && ctx.newestReplyId === source.id
  const bubbleState: ResolvedBubbleState = {
    newest,
    took: newest ? ctx.newestTook : undefined,
    canRegenerate: newest && !inThread && ctx.newestCanRegenerate,
    canShare: ctx.canShare,
    showThought: ctx.showThought,
    profile: ctx.profile,
    key: chatKey ?? ctx.key,
    hostReadOnly: ctx.hostReadOnly,
    readOnly: ctx.readOnly,
    sid: ctx.sid,
    canCancelQueued: m.delivery === 'queued' && !!m.run && ctx.cancelableQueuedRuns.has(m.run),
    canSide: !inThread && ctx.canSide,
    allowReaction: canReactFromContext(m, ctx),
    speaker: m.reaction || m.reactions?.length ? ctx.speaker : undefined,
    child: !inThread && ctx.child,
    shelf: chatKey ?? ctx.shelf,
    saved: ctx.favoriteIds.has(m.id),
    language: ctx.language,
    tz: ctx.tz,
    find: ctx.find,
  }
  return <BubbleView {...props} m={m} source={source} bubbleState={bubbleState} />
}

function StandaloneBubble(props: BubbleProps) {
  const { m: source, chatKey } = props
  const m = useMemo(() => memoAsText(source), [source])
  const bubbleState = useHQ(
    useShallow((s): ResolvedBubbleState => {
      const key = chatKey ?? s.key
      const thread = s.threads[key]
      const profile = thread?.profile ?? s.active
      const sid = thread?.sid
      const shelf = chatKey ?? libraryKey(s)
      const favorites = s.prefs.favorites[shelf]
      const newest = !!thread && source.role === 'assistant' && newestReply(thread) === source.id
      return {
        newest,
        took: newest ? turnTime(turnSeconds(s.host, s.gatewayTabs?.id, thread, source) ?? 0) : undefined,
        canRegenerate:
          newest &&
          !chatKey &&
          !s.host?.readOnly &&
          !thread.readonly &&
          !thread.archived &&
          !!turnBoundary(thread, source.id, 'regenerate', s.host?.hqCan?.rewind),
        canShare: s.host?.platform === 'darwin' || typeof navigator.share === 'function',
        showThought: s.prefs.readableThoughts,
        profile,
        key,
        hostReadOnly: !!s.host?.readOnly,
        readOnly: !!(s.host?.readOnly || thread?.readonly),
        sid,
        canCancelQueued: m.delivery === 'queued' && canCancelQueuedMessage(thread, m.run, s.host?.readOnly),
        canSide:
          !chatKey &&
          !!sid &&
          clawLook(s.host) &&
          s.status === 'online' &&
          !s.host?.readOnly &&
          !thread?.readonly,
        allowReaction:
          s.host?.engine !== 'openclaw' &&
          s.prefs.appearance['hqn.reactions'] === true &&
          !s.host?.readOnly &&
          s.status === 'online' &&
          !!reactionTarget(m, thread),
        speaker: m.reaction || m.reactions?.length ? s.bots.find((b) => b.id === profile)?.name : undefined,
        child: !chatKey && isChildThread(thread, s.prefs.replyLinks, s.prefs.sessionPrefs.botThreads),
        shelf,
        saved: !!favorites?.some((x) => x.id === m.id),
        language: s.prefs.language,
        tz: s.prefs.timezone,
        find: !!s.find,
      }
    }),
  )
  return <BubbleView {...props} m={m} source={source} bubbleState={bubbleState} />
}

export const Bubble = memo(function Bubble(props: BubbleProps) {
  const ctx = useContext(ChatBubbleContext)
  if (ctx && !props.chatKey) {
    return <BubbleFromContext {...props} ctx={ctx} />
  }
  return <StandaloneBubble {...props} />
})

function BubbleContextMenu({
  at,
  profile,
  close,
  buildItems,
}: {
  at: MenuPoint & { excerpt?: string; react?: boolean; link?: Action[] }
  profile: string
  close: () => void
  buildItems: () => Action[]
}) {
  const gbrain = useHQ((s) => s.host?.gbrainInstalled?.[profile])
  useEffect(() => {
    if (gbrain === undefined) window.dispatchEvent(new Event('hq-gbrain-ensure'))
  }, [gbrain, profile])
  return <Menu at={at} close={close} items={buildItems()} />
}

function BubbleView({
  source,
  m,
  join,
  focus,
  chatKey,
  fold,
  markers,
  bubbleState,
}: Omit<BubbleProps, 'm'> & { source: Message; m: Message; bubbleState: ResolvedBubbleState }) {
  const ownHQ = useHQ((s) => isHQ(s.host))
  const hqCan = useHQ((s) => s.host?.hqCan)
  const memoUpload = source.delivery && source.files?.find((file) => file.memo)?.upload
  const [at, menu] = useState<MenuPoint & { excerpt?: string; react?: boolean; link?: Action[] }>()
  const [reuse, confirmReuse] = useState<{ text: string; key: string; sid?: string }>()
  const [fact, reviewFact] = useState<{ text: string; key: string; profile: string }>()
  const [intent, revise] = useState<TurnAction>()
  const [dismissed, dismiss] = useState(false)
  const [fallbackOpen, setFallbackOpen] = useState(false)
  const [thoughtOpen, setThoughtOpen] = useState(false)
  const contentRoot = useRef<HTMLDivElement>(null)
  const [cancelling, cancel] = useState<string>()
  const [cancellingQueue, setCancellingQueue] = useState(false)
  const [reveal] = useState(() => !!m.revealAt && Date.now() - m.revealAt < 350)
  const {
    newest,
    took,
    canRegenerate,
    canShare,
    showThought,
    profile,
    key,
    hostReadOnly,
    readOnly,
    sid,
    canCancelQueued,
    canSide,
    allowReaction,
    speaker,
    child,
    shelf,
    saved,
    language,
    tz,
    find,
  } = bubbleState
  const reading = useReadAloud((s) =>
    s.reading?.key === key && s.reading.id === m.id ? s.reading.phase : undefined,
  )
  const playing = !!reading
  const badges = m.reaction || m.reactions?.length ? reactionChips(m, m.author || speaker || 'Bot') : []
  const nested = usePlacements(m.id)
  const placements = markers ?? nested
  const link = placements?.[0]
  const fileContext = useMemo(() => ({ key, sid, m }), [key, sid, m])
  const threadable =
    !chatKey &&
    !child &&
    !profile.startsWith('room:') &&
    !!sid &&
    !m.decision &&
    /^row:[1-9]\d*$/.test(m.id) &&
    !m.pending &&
    ['assistant', 'user'].includes(m.role)
  const focusBox = () => document.getElementById(chatKey ? 'reply-composer' : 'composer')?.focus()
  const user = m.role === 'user'
  const quote = () => {
    const s = get()
    if (s.host?.readOnly || s.threads[key]?.readonly) return
    update(key, { quoted: m })
    focusBox()
  }
  function insert(text: string) {
    const s = get(),
      t = s.threads[key]
    if (s.host?.readOnly || t?.readonly) return
    const draft = t?.draft ?? ''
    setDraft(draft + (draft && !draft.endsWith('\n') ? '\n' : '') + text, key)
    focusBox()
  }
  function useInDraft(text: string) {
    const s = get(),
      current = s.threads[key]
    if (!current || s.host?.readOnly || current.readonly) return
    if (current.draft) confirmReuse({ key, sid: current.sid, text })
    else insert(text)
  }
  const read = () => {
    if (playing) {
      stopSpeaking()
      return
    }
    dropWaitingReply()
    void speak(m.text, profile, false, undefined, { key, id: m.id }).catch(toast)
  }
  const star = () => {
    const list = get().prefs.favorites[shelf] || []
    const stored = { ...m, files: m.files?.map((f) => ({ ...f, url: undefined, thumbnail: undefined })) }
    pref({
      favorites: {
        ...get().prefs.favorites,
        [shelf]: saved ? list.filter((x) => x.id !== m.id) : [stored, ...list],
      },
    })
    toast(saved ? uiText('Removed from Library') : uiText('Saved to Library'))
  }
  const reactTo = (emoji: string) => reactToMessage(key, m.id, emoji)
  const reactions: Action[] = tapbacks.map(([emoji, name]) => ({
    label: emoji + '  ' + name,
    checked: m.reaction === emoji,
    action: () => void reactTo(emoji),
  }))
  const cancelQueued = async () => {
    if (!m.run || cancellingQueue) return
    setCancellingQueue(true)
    try {
      await cancelQueuedMessage(key, m.run)
    } catch (e) {
      toast(e)
    } finally {
      setCancellingQueue(false)
    }
  }
  const revisionActions: Action[] = []
  const reuseActions: Action[] = []
  // HQ's own Bots know a message by another id, and have no reply threads.
  const ownTurn = !chatKey && !child && !!sid && !!hqCan && (hqCan.rewind || hqCan.branch) && ownMessage(m)
  const thread = (threadable || ownTurn) && at && get().threads[key]
  if (thread) {
    if (!thread.readonly && !thread.archived && !m.protectedTurn && (!ownTurn || (hqCan?.branch && !thread.running)))
      reuseActions.push({
        label: uiText('Branch from here'),
        icon: GitBranch,
        action: () => void branchChat(key, m.id),
      })
    if (turnBoundary(thread, m.id, 'edit', hqCan?.rewind))
      revisionActions.push({ label: uiText('Edit and resend'), icon: Pencil, action: () => revise('edit') })
    if (turnBoundary(thread, m.id, 'regenerate', hqCan?.rewind))
      revisionActions.push({
        label: uiText('Regenerate reply'),
        icon: RotateCcw,
        action: () => revise('regenerate'),
      })
    if (turnBoundary(thread, m.id, 'rewind', hqCan?.rewind))
      revisionActions.push({ label: uiText('Rewind to here'), icon: History, action: () => revise('rewind') })
  }
  if (at && !readOnly && !m.decision && !m.protectedTurn) {
    const rows = get().threads[key]?.rows ?? []
    const index = rows.findIndex((row) => row.id === m.id)
    const prompt =
      !user && index > 0 ? rows.slice(0, index).findLast((row) => row.role === 'user') : undefined
    if (user && m.text.trim())
      reuseActions.unshift({ label: uiText('Use in draft…'), icon: Pencil, action: () => useInDraft(m.text) })
    else if (
      prompt?.text.trim() &&
      !prompt.protectedTurn &&
      !prompt.decision &&
      !prompt.files?.length &&
      !prompt.delivery
    )
      reuseActions.unshift({
        label: uiText('Reuse prompt in draft'),
        icon: Pencil,
        action: () => useInDraft(prompt.text),
      })
    else if (!user) reuseActions.unshift({ label: uiText('Quote reply'), icon: Reply, action: quote })
  }
  const mentionable =
    at && m.role === 'assistant' && !m.pending
      ? authorHandle(
          get().bots.find((b) => b.id === profile),
          m.authorID,
        )
      : undefined
  const targets = at ? get().bots.filter((b) => !b.hidden && b.id !== profile) : []
  const saveFact = (): Action[] => {
    const s = get()
    const t = s.threads[key]
    if (
      chatKey ||
      !t ||
      !privateBrainChat(t) ||
      t.readonly ||
      t.archived ||
      t.cachedAt ||
      s.host?.engine === 'openclaw' ||
      s.host?.readOnly ||
      s.status !== 'online' ||
      s.host?.gbrainInstalled?.[t.profile] !== true ||
      !s.bots.some((b) => b.id === t.profile && !b.hidden && !b.members && !b.gatewayReadOnly) ||
      m.pending ||
      m.delivery ||
      m.protectedTurn ||
      m.decision ||
      m.update ||
      m.commentary ||
      !['user', 'assistant'].includes(m.role) ||
      !m.text.trim()
    )
      return []
    const text = at?.excerpt ?? m.text
    return [
      {
        label: uiText('Save to GBrain'),
        icon: BookmarkPlus,
        action: () => {
          focusBox()
          reviewFact({ text, key, profile: t.profile })
        },
      },
    ]
  }
  const promptActions = (text: string): Action[] => {
    if (
      m.pending ||
      m.delivery ||
      m.protectedTurn ||
      m.decision ||
      m.update ||
      m.commentary ||
      m.role !== 'user' ||
      m.author ||
      !text.trim()
    )
      return []
    return [savePrompt(text)]
  }
  const buildMenuItems = () =>
    menuGroups(
        [
          { label: uiText('Reply'), icon: Reply, disabled: readOnly, action: quote },
          ...(mentionable
            ? [
                {
                  label: uiText('Mention'),
                  icon: AtSign,
                  disabled: readOnly,
                  action: () => {
                    if (!canEditDraft(get().host, get().threads[key])) return
                    setDraft(appendMention(get().threads[key]?.draft ?? '', mentionable), key)
                    focusBox()
                  },
                },
              ]
            : []),
          ...(canSide && m.text
            ? [
                {
                  label: uiText('Ask in Side Chat'),
                  icon: MessageSquareReply,
                  action: () => openSide(key, m.text),
                },
              ]
            : []),
          ...(threadable
            ? [
                {
                  label: link ? uiText('Open reply thread') : uiText('Reply in a thread'),
                  icon: MessageSquareReply,
                  action: () => startThread(source),
                },
                ...(link
                  ? [
                      {
                        label: uiText('Start another thread'),
                        icon: MessageSquareReply,
                        action: () => startThread(source, true),
                      },
                    ]
                  : []),
              ]
            : []),
        ],
        [
          { label: uiText('Copy'), icon: Copy, action: () => void copy(m.text) },
          ...(!m.protectedTurn && m.text && !m.decision
            ? [
                {
                  label: uiText('Select Text'),
                  icon: FileText,
                  action: () => {
                    const body = contentRoot.current?.querySelector('.user-content,.markdown')
                    if (body) window.getSelection()?.selectAllChildren(body)
                  },
                },
              ]
            : []),
          ...promptActions(m.text),
          ...(!m.pending &&
          !m.delivery &&
          !m.commentary &&
          !m.update &&
          ['user', 'assistant'].includes(m.role)
            ? [
                {
                  label: canShare ? uiText('Share message…') : uiText('Copy readable text'),
                  icon: Share,
                  action: () => {
                    try {
                      void shareText(shareMessage(m)).catch(toast)
                    } catch (e) {
                      toast(e)
                    }
                  },
                },
              ]
            : []),
          ...(targets.length && !hostReadOnly
            ? [
                {
                  label: uiText('Forward to Bot'),
                  icon: Forward,
                  sub: targets.map((bot) => ({
                    label: bot.name,
                    action: () => {
                      const before = get()
                      if (before.host?.readOnly) return
                      const scope = gatewayScope(before.host, before.gatewayTabs?.id)
                      const to = bot.id + '::'
                      void selectBot(bot.id)
                        .then(() => {
                          const after = get()
                          if (
                            after.host?.readOnly ||
                            after.active !== bot.id ||
                            after.key !== to ||
                            after.threads[to]?.readonly ||
                            gatewayScope(after.host, after.gatewayTabs?.id) !== scope
                          )
                            return
                          setDraft([after.threads[to]?.draft, m.text].filter(Boolean).join('\n'), to)
                        })
                        .catch(toast)
                    },
                  })),
                },
              ]
            : []),
          {
            label: saved ? uiText('Remove from Library') : uiText('Save to Library'),
            icon: saved ? BookmarkCheck : Bookmark,
            action: star,
          },
          ...saveFact(),
          ...messagePins(m, key),
          {
            label: playing ? uiText('Stop reading') : uiText('Read aloud'),
            icon: playing ? VolumeX : Volume2,
            action: read,
          },
          ...(allowReaction
            ? [
                {
                  label: uiText('React'),
                  sub: reactions,
                },
              ]
            : []),
        ],
        reuseActions,
        revisionActions,
        m.role === 'assistant' && !m.pending ? reportReply(m.text) : [],
        ...(canCancelQueued || cancellingQueue
          ? [
              [
                {
                  label: cancellingQueue ? 'Cancelling…' : 'Cancel message',
                  icon: X,
                  danger: true,
                  disabled: cancellingQueue,
                  action: () => void cancelQueued(),
                },
              ],
            ]
          : []),
      )
  function showMenu(point: MenuPoint, root: Element) {
    const selection = window.getSelection()
    const content = root.querySelector('.markdown,.user-content')
    const excerpt =
      selection && content?.contains(selection.anchorNode) && content.contains(selection.focusNode)
        ? selection.toString().trim()
          ? selection.toString()
          : undefined
        : undefined
    menu({ ...point, excerpt })
  }
  const selectionItems = (excerpt: string): Action[] => [
    {
      label: uiText('Reply to selection'),
      icon: Reply,
      disabled: readOnly,
      action: () => {
        const s = get()
        if (s.host?.readOnly || s.threads[key]?.readonly) return
        update(key, { quoted: { ...m, text: excerpt, excerpt: true, files: undefined } })
        window.getSelection()?.removeAllRanges()
        focusBox()
      },
    },
    ...(canSide
      ? [
          {
            label: uiText('Ask in Side Chat'),
            icon: MessageSquareReply,
            action: () => openSide(key, excerpt),
          },
        ]
      : []),
    { label: uiText('Copy selection'), icon: Copy, action: () => void copy(excerpt) },
    ...selectionWords(excerpt, profile),
    ...promptActions(excerpt),
    ...saveFact(),
    ...(!chatKey ? [{ label: uiText('Find in chat'), icon: Search, action: () => findInChat(excerpt) }] : []),
  ]
  const context = (e: MouseEvent) => {
    e.preventDefault()
    const link = linkMenu(e.target, key)
    if (link) return menu({ x: e.clientX, y: e.clientY, link })
    if (onlyThought(m)) return
    showMenu({ x: e.clientX, y: e.clientY }, e.currentTarget)
  }
  if (m.update)
    return (
      <UpdateBubble
        m={m}
        profile={profile}
        keyName={key}
        chatKey={chatKey}
        focus={focus}
        find={find}
      />
    )
  // HQ's own Bots need no connection or gateway. What helps is to send the message again.
  const recovery = ownHQ && m.recovery !== 'context' ? 'retry' : m.recovery
  if (m.role === 'error' && dismissed && !focus)
    return (
      <button className="reveal-steps" data-keep-history data-mid={m.id} onClick={() => dismiss(false)}>
        {uiText('Show error')}
      </button>
    )
  if (m.role === 'note' && m.questionDismissed && m.result)
    return <DismissedQuestion mid={m.id} detail={m.result} open={focus} />
  if (m.role === 'note' && m.result)
    return <NoteResultBubble m={m} profile={profile} keyName={key} focus={focus} find={find} />
  if (m.replyCheck) return <div className="note reply-check" role="status" data-mid={m.id}>{uiText(m.text)} <button className="reveal-steps" onClick={() => {
    const thread = get().threads[chatKey || get().key]
    if (thread?.sid) void window.hq.call('replyRetry', { profile: thread.profile, sid: thread.sid, run: m.replyCheck! })
      .catch(() => toast(uiText('Couldn’t check this reply.')))
  }}>{uiText('Try again')}</button></div>
  const failover = m.role === 'note' ? fallbackRow(m.text) : undefined
  if (failover && 'view' in failover)
    return <FallbackNote id={m.id} view={failover.view} profile={profile} linked={!!chatKey} />
  if (m.role === 'note')
    return (
      <div data-mid={m.id} className="message-note" title={m.result}>
        {failover?.restored ?? (m.protectedTurn || m.text === 'You replied instead' ? uiText(m.text) : m.text)}
        {m.expiredRule && <ExpiredRule rule={m.expiredRule} chatKey={chatKey ?? key} />}
      </div>
    )
  return (
    <div
      ref={contentRoot}
      className={`message ${user ? 'user' : 'assistant'} ${join ? 'joined' : ''} ${focus ? 'match' : ''} ${m.role === 'error' ? 'has-error' : ''}`}
      data-mid={m.id}
      data-reading={reading}
      data-keep-history={
        !!(
          at ||
          reuse ||
          fact ||
          intent ||
          playing ||
          m.delivery === 'unknown' ||
          cancelling ||
          cancellingQueue ||
          dismissed
        ) || undefined
      }
    >
      {!!m.time && (
        <time dateTime={new Date(m.time).toISOString()}>{formatClock(m.time, language || '', tz || '')}</time>
      )}
      {m.author && <div className="author">{m.author}</div>}
      {m.sourceLine && <small className="message-source">{m.sourceLine}</small>}
      {m.fallback && (
        <details className="chat-update model-change" onToggle={(e) => setFallbackOpen(e.currentTarget.open)}>
          <summary>
            <ChevronDown size={14} />
            {uiText('Model fallback ·')} {m.fallback.title}
          </summary>
          {(fallbackOpen || find) && (
            <>
              <span>{m.fallback.detail || uiText('The requested model was unavailable.')}</span>
              <FallbackFix notice={m.fallback.notice} profile={profile} linked={!!chatKey} />
            </>
          )}
        </details>
      )}
      {m.replyContext && (
        <button
          className="quoted-context"
          onClick={(e) => {
            const ref = m.replyContext?.id
            const target =
              ref && get().threads[key]?.rows.find((r) => r.id === 'row:' + ref || r.sourceId === ref)
            if (target && !chatKey) set({ focusMessage: target.id })
            else if (target) {
              const log = e.currentTarget.closest('.thread-log') ?? document
              Array.from(log.querySelectorAll<HTMLElement>('[data-mid]'))
                .find((node) => node.dataset.mid === target.id)
                ?.scrollIntoView({ block: 'center' })
            } else toast(uiText('The original message is outside this page.'))
          }}
        >
          ↩ {m.replyContext.text}
        </button>
      )}
      <div className="bubble-line">
        {reading === 'speaking' && (
          <span className="reading-mark" role="img" aria-label={uiText('Being read aloud')} />
        )}
        <div
          className={'bubble' + (reveal ? ' immediate-answer' : '')}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
              e.preventDefault()
              const linked = linkMenu(e.target, key)
              if (linked) {
                const box = (e.target as Element).getBoundingClientRect()
                return menu({ x: box.left, y: box.bottom + 6, link: linked })
              }
              const rect = e.currentTarget.getBoundingClientRect()
              showMenu({ x: rect.left, y: rect.bottom + 6 }, e.currentTarget)
            }
          }}
          title={m.time ? formatClock(m.time, language || '', tz || '', true) : ''}
          onContextMenu={context}
        >
          {(showThought || ownHQ) && m.thought && (
            <details className="thought-detail" onToggle={(e) => setThoughtOpen(e.currentTarget.open)}>
              <summary>
                {uiText('Thinking')}
                {m.thoughtSeconds ? ' · ' + m.thoughtSeconds + 's' : ''}
              </summary>
              {(thoughtOpen || find) && <p>{m.thought}</p>}
            </details>
          )}
          {user &&
            m.files?.map((file, i) => (
              <FileChip
                file={file}
                key={file.id + i}
                chatKey={key}
                related={m.files}
                failed={
                  m.delivery === 'failed' && !readOnly && !ownHQ
                    ? {
                        retry: () => void send(undefined, false, m.id, key),
                        remove: () => removeFailedFile(m.id, key, file.id),
                      }
                    : undefined
                }
              />
            ))}
          {user ? (
            m.text && (
              <LongText text={m.text} show={focus || !!m.voiceTitle}>
                {m.isVoiceMemo && (
                  <Mic
                    className="memo-indicator"
                    size="1em"
                    role="img"
                    aria-label={uiText('Voice memo')}
                    aria-hidden={m.text === memoFallback}
                    focusable="false"
                  />
                )}
                {m.voiceTitle && m.text.startsWith(m.voiceTitle + '\n\n') ? (
                  <details
                    className="voice-record"
                    open={focus || undefined}
                  >
                    <summary>
                      <ChevronDown size={15} />
                      {m.voiceTitle}
                    </summary>
                    <div>{m.text.slice(m.voiceTitle.length + 2)}</div>
                    {fold && (
                      <button className="link" aria-expanded={fold.expanded} onClick={fold.toggle}>
                        {fold.expanded ? uiText('Hide') : uiText('Show')} original messages ({fold.count})
                      </button>
                    )}
                  </details>
                ) : (
                  <UserText text={m.text} />
                )}
              </LongText>
            )
          ) : (
            <FileContext.Provider value={fileContext}>
              <ReplyBody m={m} chatKey={key} />
            </FileContext.Provider>
          )}
          {!user &&
          !m.pending &&
          !m.delivery &&
          !m.protectedTurn &&
          !m.author &&
          (m.files?.length || /\.html?|\.tile\.json/i.test(m.text)) ? (
            <TileDelivery threadKey={key} message={m} />
          ) : null}
        </div>
        {!m.pending && !onlyThought(m) && (
          <span className="message-actions">
            {allowReaction && (
              <Button
                plain
                icon={SmilePlus}
                label={uiText('React')}
                size={15}
                aria-haspopup="menu"
                aria-expanded={!!at?.react}
                onClick={(e) => menu(at ? undefined : { ...anchor(e, false, user), react: true })}
              />
            )}
            <Button
              plain
              icon={Reply}
              label={uiText('Reply')}
              size={15}
              disabled={readOnly}
              onClick={quote}
            />
            <Button
              plain
              icon={Clipboard}
              label={uiText('Copy message')}
              size={15}
              onClick={() => void copy(m.text)}
            />
            {newest && !!m.text.trim() && (
              <Button
                plain
                icon={playing ? VolumeX : Volume2}
                label={playing ? uiText('Stop reading') : uiText('Read aloud')}
                className="newest-only"
                aria-pressed={playing}
                size={15}
                onClick={read}
              />
            )}
            {canRegenerate && (threadable || ownTurn) && (
              <Button
                plain
                className="newest-only"
                icon={RotateCcw}
                label={uiText('Regenerate reply')}
                size={15}
                onClick={() => revise('regenerate')}
              />
            )}
            <Button
              plain
              icon={MoreHorizontal}
              data-message-menu
              label={uiText('Message actions')}
              size={16}
              aria-haspopup="menu"
              aria-expanded={!!at && !at.react}
              onClick={(e) => {
                if (at) return menu(undefined)
                const root = e.currentTarget.closest('.bubble-line')?.querySelector('.bubble')
                const point = anchor(e, false, user)
                // A window shortcut clicks the action button without focusing it.
                // Let Menu return to the bubble or composer that actually invoked it.
                if (e.detail === 0 && document.activeElement !== e.currentTarget) delete point.trigger
                if (root) showMenu(point, root)
                else menu(point)
              }}
            />
            {took && (
              <small className="turn-time newest-only" title={uiText('Time taken')}>
                <span className="sr-only">{uiText('Time taken')} </span>
                {took}
              </small>
            )}
          </span>
        )}
      </div>
      {threadable && link && <Markers placements={placements} />}
      {!user && !m.pending && !m.author && m.text.includes('https://connect.composio.dev/link/') && (
        <Suspense>
          <SignInLinks m={m} chatKey={key} />
        </Suspense>
      )}
      {!!badges.length && (
        <div role="group" aria-label={uiText('Reactions')} className="message-reactions">
          {badges.map(({ emoji, authors, mine }) => {
            const label = reactionName(emoji) + ' from ' + authors.join(', ')
            const badge = emoji + (authors.length > 1 ? ' ' + authors.length : '')
            return mine && allowReaction ? (
              <button
                key={emoji}
                aria-label={'Remove reaction ' + label}
                onClick={() => void reactTo(emoji)}
                title={label}
              >
                {badge}
              </button>
            ) : (
              <span key={emoji} role="img" aria-label={label} title={label}>
                {badge}
              </span>
            )
          })}
        </div>
      )}
      {m.recovery && (
        <div className="message-recovery">
          {recovery === 'billing' ? (
            <button onClick={() => openAgent('system', 'usage', profile)}>{uiText('View usage')}</button>
          ) : recovery === 'reconnect' || recovery === 'start' ? (
            <button onClick={() => void loadChat(key, false, 'retry')}>{uiText('Reconnect')}</button>
          ) : recovery === 'owner' ? (
            <button onClick={() => set({ gatewayOpen: true })}>{uiText('Check gateway')}</button>
          ) : (
            <button
              disabled={readOnly}
              onClick={() => {
                const s = get(),
                  t = s.threads[key]
                if (s.host?.readOnly || t?.readonly) return
                const i = t?.rows.findIndex((r) => r.id === m.id)
                const prompt = t?.rows.slice(0, i).findLast((r) => r.role === 'user')
                if (
                  !prompt ||
                  prompt.decision ||
                  prompt.protectedTurn ||
                  prompt.files?.length ||
                  prompt.delivery
                )
                  return toast(uiText('Review the original request before sending a new message.'))
                if (t.draft && t.draft !== prompt.text)
                  return toast(uiText('Finish your current draft first.'))
                setDraft(prompt.text, key)
                focusBox()
              }}
            >
              {recovery === 'context' ? uiText('Shorten request') : uiText('Review request')}
            </button>
          )}
          <button onClick={() => void copy(m.text)}>{uiText('Copy error')}</button>
          <button onClick={() => dismiss(true)}>{uiText('Dismiss')}</button>
        </div>
      )}
      {/* A message to one of HQ's own Bots looks like any other from the start. Only trouble shows. */}
      {ownHQ && m.delivery === 'failed' && (
        <NotSent m={m} chatKey={key} missing={!!source.files?.some((f) => f.missing)} edited={focusBox} />
      )}
      {!ownHQ && m.delivery && (
        <div className="delivery">
          {memoUpload && memoUpload !== 'uploaded' && (
            <span role="status">
              {memoUpload === 'failed'
                ? uiText('Upload failed')
                : memoUpload === 'uploading'
                  ? uiText('Uploading…')
                  : uiText('Waiting to upload')}
            </span>
          )}
          {m.decision && m.delivery === 'unknown' ? (
            <span>{uiText('Delivery unconfirmed · Check the original request')}</span>
          ) : m.delivery === 'sending' ? (
            m.uploadAttempt &&
            source.files?.some((f) => f.upload === 'waiting' || f.upload === 'uploading') ? (
              <button
                disabled={cancelling === m.uploadAttempt}
                onClick={async () => {
                  const attempt = m.uploadAttempt
                  const chat = get().threads[key]
                  if (!attempt || !chat?.rows.some((row) => row.id === m.id && row.uploadAttempt === attempt))
                    return
                  cancel(attempt)
                  try {
                    const stopped = await window.hq.call('cancelUpload', {
                      profile: chat.profile,
                      id: m.id,
                      attempt,
                    })
                    if (!stopped && get().threads[key]?.rows.some((row) => row.uploadAttempt === attempt))
                      toast('This upload has finished. Check the message for delivery.')
                  } catch (error) {
                    cancel(undefined)
                    toast(error)
                  }
                }}
              >
                {cancelling === m.uploadAttempt ? 'Cancelling…' : 'Cancel upload'}
              </button>
            ) : (
              <>
                {uiText('Sending…')}
                <WithdrawSend m={m} chatKey={key} />
              </>
            )
          ) : m.delivery === 'queued' ? (
            <>
              <span>{cancellingQueue ? 'Cancelling…' : uiText('Queued')}</span>
              {canCancelQueued && !cancellingQueue && (
                <button onClick={() => void cancelQueued()}>{uiText('Cancel')}</button>
              )}
            </>
          ) : (
            <>
              <span role={m.delivery === 'failed' && source.files?.length ? 'alert' : undefined}>
                {m.delivery === 'unknown'
                  ? uiText('Delivery unconfirmed')
                  : m.result || uiText('Couldn’t send')}
              </span>
              {m.delivery === 'unknown' ? (
                <DeliveryRetry
                  key={JSON.stringify([key, sid, m.id])}
                  chatKey={key}
                  id={m.id}
                  missing={!!source.files?.some((f) => f.missing)}
                />
              ) : source.files?.some((f) => f.missing) ? (
                <span>{uiText('Edit to replace missing files.')}</span>
              ) : (
                <button onClick={() => void send(undefined, false, m.id, key)}>{uiText('Retry')}</button>
              )}
              {m.delivery === 'unknown' && <WithdrawSend m={m} chatKey={key} />}
              <button
                onClick={() => {
                  if (editFailed(m.id, key)) focusBox()
                }}
              >
                {uiText('Edit')}
              </button>
              <button onClick={() => discardFailed(m.id, key)}>{uiText('Dismiss')}</button>
            </>
          )}
        </div>
      )}
      {m.sent && !m.delivery && <SentHistoryStatus until={m.sent.until} />}
      {at && (
        <BubbleContextMenu
          at={at}
          profile={profile}
          close={() => menu(undefined)}
          buildItems={() => (at.react ? reactions : (at.link ?? (at.excerpt ? selectionItems(at.excerpt) : buildMenuItems())))}
        />
      )}
      {fact?.key === key && (
        <GBrainSave
          profile={fact.profile}
          initial={fact.text}
          chatKey={key}
          onClose={() => reviewFact(undefined)}
        />
      )}
      {reuse && (
        <Dialog
          label={uiText('Insert into draft?')}
          header
          onClose={() => confirmReuse(undefined)}
          footer={
            <>
              <button className="secondary" data-focus onClick={() => confirmReuse(undefined)}>
                {uiText('Cancel')}
              </button>
              <button
                className="primary"
                onClick={() => {
                  confirmReuse(undefined)
                  const current = get().threads[key]
                  if (current && key === reuse.key && current.sid === reuse.sid) insert(reuse.text)
                }}
              >
                {uiText('Insert')}
              </button>
            </>
          }
        >
          <div className="dialog-body">{uiText('Add this message after your current text.')}</div>
        </Dialog>
      )}
      {intent && <ReviseTurn threadKey={key} mid={m.id} action={intent} close={() => revise(undefined)} />}
    </div>
  )
}
