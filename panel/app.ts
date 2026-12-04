// Pit Wall's visual panel: an org chart of what you launched (you → projects → open sessions),
// who is waiting on you, and every worktree. It reads everything from the plugin's worker.
import '../src/protocol'
import type { FrameEvents } from 'orca/frame'
import type { AgentRow, BotChat, PrInfo, RowState, SessionOrigin, SessionSelection, Snapshot, WorktreeRow } from '../src/protocol'
import { short } from '../src/time'
import { providerName } from './provider-name'
import {
  buildView,
  canBeSeen,
  groupWorktrees,
  pruneSeen,
  queueAfterRefresh,
  seenKey,
  type ProjectWorktrees,
  type PrRow,
  type QueueFilter,
  type Queues,
  type Seen,
  type View
} from '../src/view'

const REFRESH_MS = 5000
const SELECTION_REFRESH_MS = 4000
const EVENT_DEBOUNCE_MS = 400
const SEEN_KEY = 'seen'
const HIDDEN_ORIGINS_KEY = 'queue-hidden-origins'
const TOUR_SEEN_KEY = 'first-run-guide-v1'
const TOUR_LANGUAGE_KEY = 'guide-language'
const PROJECT_MAP_KEY = 'project-map-expanded'
const GITHUB_REPOSITORY = 'https://github.com/Jayden72Huang/orca-pit-wall-plus'
/** Longest animation period in index.html; every other period divides it. */
const ANIM_MS = 3200
type Tab = 'overview' | 'sessions' | 'worktrees' | 'prs' | 'bots'
const QUEUE_FILTERS: QueueFilter[] = ['needs-you', 'todo', 'working']
const SESSION_ORIGINS = ['cli', 'automation', 'manual', 'unknown'] as const
type OriginFilter = typeof SESSION_ORIGINS[number]

const STATE: Record<RowState, { tag: string; color: string; legend: string }> = {
  blocked: { tag: 'PERMISSION', color: 'var(--c-blocked)', legend: 'needs permission' },
  waiting: { tag: 'QUESTION', color: 'var(--c-waiting)', legend: 'question' },
  idle: { tag: 'IDLE', color: 'var(--c-idle)', legend: 'idle' },
  done: { tag: 'DONE', color: 'var(--c-done)', legend: 'done' },
  working: { tag: 'WORKING', color: 'var(--c-working)', legend: 'working' }
}

const app = document.getElementById('app') as HTMLElement
const tour = document.querySelector<HTMLDialogElement>('#tour-dialog')!
const tourTitle = document.getElementById('tour-title')!
const tourText = document.getElementById('tour-text')!
const tourProgress = document.getElementById('tour-progress')!
const tourLanguages = document.getElementById('tour-languages')!
const tourBack = document.querySelector<HTMLButtonElement>('#tour-back')!
const tourNext = document.querySelector<HTMLButtonElement>('#tour-next')!
const tourSkip = document.querySelector<HTMLButtonElement>('#tour-skip')!
let tourLanguage: 'en' | 'zh-CN' = /^zh\b/i.test(navigator.language) ? 'zh-CN' : 'en'
let tourLanguageSave = Promise.resolve()
const localized = (english: string, simplifiedChinese: string): string => tourLanguage === 'zh-CN' ? simplifiedChinese : english
const tourSteps = [
  {
    target: '#jump-needs-you',
    title: () => localized('Start with what needs you', '先看哪里需要你介入'),
    text: () => localized('Waiting on you counts permission requests and questions. The lock and question mark show each count. Click the counter to jump to those sessions.', 'Waiting on you 统计等你授权或回答的会话。锁和问号分别标出数量，点击统计卡即可跳到对应列表。')
  },
  {
    target: '.queue-tabs',
    title: () => localized('Check the right queue', '按状态查看会话'),
    text: () => localized('Waiting on you opens first when a session needs a response. To do shows recent results to review, and Working shows active sessions.', '有会话等你处理时会先打开 Waiting on you。To do 查看最近完成的结果，Working 查看还在运行的任务。')
  },
  {
    target: '#queue-source-trigger',
    fallback: '.queue-tabs',
    title: () => localized('Filter by how a session started', '按创建来源筛选'),
    text: () => localized('Filter To do and Working by session source. All requests that need a response stay visible in Waiting on you.', 'To do 和 Working 可按会话来源筛选。所有需要你处理的会话都会显示在 Waiting on you。')
  },
  {
    target: '.current-session, #queue-results .item',
    fallback: '#queue-heading',
    title: () => localized('Find the session you are viewing', '找到你正在看的会话'),
    text: () => localized('On macOS, Current Session follows the active Orca terminal. A card title opens its session, and its folder path opens the workspace. The timestamp and source are on the right.', '在 macOS 上，Current Session 会跟随你当前打开的 Orca 终端。卡片标题会打开会话，文件夹路径会打开工作区。右侧显示时间和来源。')
  },
  {
    target: '#chart-toggle',
    title: () => localized('See sessions grouped by project', '按项目查看并发会话'),
    text: () => localized('Expand Project map to see which projects have sessions running or waiting. Collapse it to leave more room for the queues.', '展开 Project map，可以看各项目里哪些会话在运行或等待处理。需要快速清待办时，可以把项目图折叠起来。')
  },
  {
    target: '#panel-tabs',
    title: () => localized('Review sessions, worktrees and PRs', '检查会话、工作区和 PR'),
    text: () => localized('Sessions shows the full session list. Worktrees shows branches and their checks by project. PRs puts failed checks first, followed by running checks and reviews.', 'Sessions 查看完整会话列表，Worktrees 按项目查看分支和检查状态，PRs 优先显示检查失败的 PR，再列出检查中和待审阅的 PR。')
  }
]
let tourPending = false
let tourStep = 0
let tourReturnTab: Tab = 'overview'
let tourScroll = 0
let snap: Snapshot | null = null
let seen: Seen = {}
let tab: Tab = 'overview'
let queueFilter: QueueFilter = 'todo'
let newestFirst = true
let chartExpanded = true
let chartExpandedByDefault = true
let chartPreferenceSave = Promise.resolve()
let hiddenOrigins = new Set<OriginFilter>()
let originSave = Promise.resolve()
let error: string | null = null
let lastOk = 0
/** What Orca says is focused now (`workspace.changed`); null when nothing is. */
type Focus = FrameEvents['workspace.changed']['context']
let focus: Focus = null
let selection: SessionSelection | null = null
let readingSelection = false
let selectionRevision = 0
let highlightedPane: string | null = null
/** The snapshot id of the focused workspace, worked out once per draw. */
let here: string | null = null
/** Rows by id, for clicks: the DOM only carries the id. */
let rows = new Map<string, AgentRow>()
/** Each worktree's PR, so a session can show the one where it works. Rebuilt on every draw. */
let prByWorkspace = new Map<string, PrInfo>()

// ---------- data ----------

let inFlight = false
async function refresh(): Promise<void> {
  if (inFlight) return
  inFlight = true
  try {
    const next = await orca.plugin.request('snapshot', undefined, { timeoutMs: 20000 })
    queueFilter = queueAfterRefresh(queueFilter, snap, next)
    snap = next
    lastOk = Date.now()
    error = null
    const pruned = pruneSeen(snap, seen)
    if (pruned) await saveSeen(pruned)
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
  } finally {
    inFlight = false
    render()
  }
}

async function refreshSelection(): Promise<void> {
  if (readingSelection || document.visibilityState !== 'visible') return
  readingSelection = true
  const revision = selectionRevision
  try {
    const next = await orca.plugin.request('selection', undefined, { timeoutMs: 2400 }).catch(() => null)
    if (revision === selectionRevision) setSelection(next)
  } finally {
    readingSelection = false
  }
}

function setSelection(next: SessionSelection | null): void {
  if (next?.paneKey === selection?.paneKey && next?.workspaceId === selection?.workspaceId) return
  selection = next
  render()
}

async function loadSeen(): Promise<void> {
  try {
    const value = await orca.storage.get(SEEN_KEY)
    seen = value && typeof value === 'object' && !Array.isArray(value) ? (value as Seen) : {}
  } catch {
    seen = {}
  }
}

async function loadHiddenOrigins(): Promise<void> {
  try {
    const stored = await orca.storage.get(HIDDEN_ORIGINS_KEY)
    if (Array.isArray(stored)) hiddenOrigins = new Set(SESSION_ORIGINS.filter((origin) => stored.includes(origin)))
  } catch {
    hiddenOrigins = new Set()
  }
}

function setHiddenOrigins(next: Set<OriginFilter>): void {
  hiddenOrigins = next
  render()
  const saved = [...next]
  originSave = originSave.then(async () => {
    await orca.storage.set(HIDDEN_ORIGINS_KEY, saved)
  }).catch(() => console.warn('[pit-wall] could not save the session source filter'))
}

async function saveSeen(next: Seen): Promise<void> {
  seen = next
  try {
    await orca.storage.set(SEEN_KEY, next)
  } catch (e) {
    console.error('[pit-wall] could not save seen sessions', e)
  }
}

function openRow(row: AgentRow): void {
  if (canBeSeen(row) && !seen[seenKey(row)]) {
    void saveSeen({ ...seen, [seenKey(row)]: true }).then(render)
  }
  open(row.workspaceId, row.terminalId, row.sessionId, row.paneKey, row.botChat)
}

function open(workspaceId: string, terminalId?: string | null, sessionId?: string, paneKey?: string, botChat?: BotChat): void {
  const input = { workspaceId, ...(terminalId ? { terminalId } : {}),
    ...(sessionId ? { sessionId } : {}), ...(paneKey ? { paneKey } : {}), ...(botChat ? { botChat } : {}) }
  orca.plugin.request('open', input, { timeoutMs: 22000 }).then(({ ok }) => {
    if (!ok) throw new Error('Orca could not open this session or workspace.')
  }).catch((e: unknown) => {
    error = `Could not open: ${e instanceof Error ? e.message : String(e)}`
    render()
  })
}

/**
 * Which snapshot workspace is the one open in Orca. The context's id is not always the id
 * `workspace.list` uses, so its terminals and then its name and branch settle it.
 */
function focusedWorkspace(s: Snapshot, f: Focus): string | null {
  if (!f) return null
  if (f.workspaceId && s.worktrees.some((w) => w.workspaceId === f.workspaceId)) return f.workspaceId
  const terminals = new Set(f.terminals.map((t) => t.id))
  const byTerminal = [...s.waiting, ...s.working].find((a) => a.terminalId && terminals.has(a.terminalId))
  if (byTerminal) return byTerminal.workspaceId
  const branch = f.branch.replace(/^refs\/heads\//, '')
  const byName = s.worktrees.filter((w) => w.name === f.displayName && (!branch || w.branch === branch))
  return byName.length === 1 ? byName[0].workspaceId : null
}

/** Orca can ask for permission the first time the plugin opens a host. */
function openExternal(url: string, description: string): void {
  if (!orca.shell) {
    error = 'Opening links needs the Orca desktop app.'
    render()
    return
  }
  orca.shell.openExternal(url).catch((e: unknown) => {
    error = `Could not open ${description}: ${e instanceof Error ? e.message : String(e)}`
    render()
  })
}

const isHere = (workspaceId: string): string => (workspaceId === here ? ' here' : '')
const isSelectedSession = (a: AgentRow): boolean => !!selection?.paneKey && a.paneKey === selection.paneKey
const HERE_TITLE = ' · open now'

// ---------- html helpers ----------

const esc = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const ago = (at: number | null): string => (at ? short(at, Date.now()) : '')

const where = (a: { project: string; workspace: string }): string =>
  a.project === a.workspace ? a.project : `${a.project} › ${a.workspace}`

const initial = (s: string): string => esc((s.trim()[0] ?? '?').toUpperCase())

function rowId(a: AgentRow): string {
  rows.set(a.key, a)
  return esc(a.key)
}

// ---------- pieces ----------

/** Classes for a row by its state; a session you've already seen stays still. */
function live(state: RowState, isSeen: boolean): string {
  return isSeen ? ' seen' : ` s-${state}`
}

const LOCK =
  '<svg viewBox="0 0 24 26" fill="currentColor"><path d="M6 10V7a6 6 0 0 1 12 0v3h1a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V12a2 2 0 0 1 2-2h1zm3 0h6V7a3 3 0 0 0-6 0v3z"/></svg>'
const CHECK =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3 8.5l3.2 3L13 4.5"/></svg>'
const ORIGINS: Record<OriginFilter, { label: string; description: string; glyph: string }> = {
  automation: {
    label: 'Auto',
    description: 'Created by an Orca automation',
    glyph: '<path d="M6.8 2.7h2.4l.4 1.5.9.5 1.5-.4 1.2 2.1-1.1 1.1v1l1.1 1.1-1.2 2.1-1.5-.4-.9.5-.4 1.5H6.8l-.4-1.5-.9-.5-1.5.4-1.2-2.1 1.1-1.1v-1L2.8 6.4 4 4.3l1.5.4.9-.5z"/><circle cx="8" cy="8" r="1.7"/>'
  },
  cli: {
    label: 'CLI',
    description: 'Launched from the Orca CLI',
    glyph: '<rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="m4.5 6 2 2-2 2m4 0H11"/>'
  },
  manual: {
    label: 'Manual',
    description: 'Created from the Orca desktop UI',
    glyph: '<circle cx="8" cy="5" r="2.3"/><path d="M3.1 13c.5-2.4 2.1-3.5 4.9-3.5s4.4 1.1 4.9 3.5"/>'
  },
  unknown: {
    label: 'Unknown',
    description: 'No verified creation source for this session',
    glyph: '<circle cx="8" cy="8" r="5.5" stroke-dasharray="1.3 1.8"/><path d="M6.2 8h3.6"/>'
  }
}

/** The state's shape: what it is reads from the shape, motion only where something is happening. */
function icon(state: RowState): string {
  const inner =
    state === 'working'
      ? '<i></i><i></i><i></i>'
      : state === 'waiting'
        ? '?'
        : state === 'blocked'
          ? LOCK
          : state === 'done'
            ? CHECK
            : '<span class="dot"></span>'
  return `<span class="ic ic-${state}" style="--c:${STATE[state].color}">${inner}</span>`
}

/** A finished session you haven't opened yet. Only the org chart says so: the lists already split new from seen. */
const isNew = (a: AgentRow, isSeen: boolean): boolean => a.state === 'done' && !isSeen
const NEW = '<span class="new">NEW</span>'

const PR_GLYPH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v12"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/></svg>'

/** The session's PR on its own line, a link to GitHub; nothing when its worktree has none. */
function prLine(a: AgentRow): string {
  const pr = prByWorkspace.get(a.workspaceId)
  if (!pr) return ''
  const label = `${PR_GLYPH}<b>#${pr.number}</b>`
  return pr.url
    ? `<button class="pr-line" data-pr="${esc(pr.url)}" title="${esc(`Open #${pr.number} on GitHub · ${pr.title}`)}">${label}<span class="arrow">↗</span></button>`
    : `<span class="pr-line" title="${esc(pr.title)}">${label}</span>`
}

const FOLDER_OPEN =
  '<svg class="workspace-folder" aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12.5V4.3c0-.7.5-1.2 1.2-1.2h3l1.3 1.4h4.2c.7 0 1.2.5 1.2 1.2v.8M2 12.5l2.1-5.2c.1-.4.5-.8 1-.8H14c.4 0 .7.4.5.8l-1.7 4.4c-.2.5-.7.8-1.2.8H2Z"/></svg>'

function workspaceLink(a: AgentRow, label: string, className: string, icons = ''): string {
  if (a.botChat) {
    const action = esc(`Open bot chat: ${a.workspace}`)
    return `<button class="workspace-link ${className}" data-row="${rowId(a)}" title="${action}" aria-label="${action}">
      ${icons}<span class="trunc">${esc(label)}</span>
    </button>`
  }
  const action = esc(`Open workspace: ${a.workspace}`)
  return `<button class="workspace-link ${className}" data-ws="${esc(a.workspaceId)}" title="${action}" aria-label="${action}">
    ${icons}<span class="trunc">${esc(label)}</span>
  </button>`
}

function sessionAction(a: AgentRow): string {
  const action = a.terminalId ? 'Open terminal' : 'Open session'
  const source = ORIGINS[a.origin ?? 'unknown']
  return esc(`${action}: ${a.title} · ${source.description}`)
}

function originMark(origin: SessionOrigin | 'unknown', showLabel = false): string {
  const source = ORIGINS[origin]
  return `<span class="session-origin" data-origin="${origin}" title="${source.description}" aria-hidden="true">
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round">${source.glyph}</svg>
    ${showLabel ? `<span>${source.label}</span>` : ''}
  </span>`
}

function kpi(label: string, value: number, color: string, filter?: QueueFilter, breakdown = ''): string {
  const style = `class="kpi${value ? '' : ' zero'}" style="--c:${color}"`
  const content = `<span class="label">${label}</span>
    <span class="kpi-metrics"><span class="value">${value}</span>${breakdown}</span>`
  return filter
    ? `<button ${style} id="jump-${filter}" data-queue-jump="${filter}" aria-controls="queue-results">${content}</button>`
    : `<div ${style}>${content}</div>`
}

function attentionBreakdown(sessions: AgentRow[]): string {
  const permissions = sessions.filter((a) => a.state === 'blocked').length
  const questions = sessions.length - permissions
  const count = (state: 'blocked' | 'waiting', value: number, label: string) =>
    `<span class="attention-count" role="img" aria-label="${label}" title="${label}">${icon(state)}<span>${value}</span></span>`
  return `<span class="attention-breakdown">
    ${count('blocked', permissions, `${permissions} permission request${permissions === 1 ? '' : 's'}`)}
    ${count('waiting', questions, `${questions} question${questions === 1 ? '' : 's'}`)}
  </span>`
}

function node(a: AgentRow, isSeen: boolean, showWorkspace: boolean): string {
  const s = STATE[a.state]
  const row = rowId(a)
  const current = isSelectedSession(a)
  return `<article class="node${live(a.state, isSeen)}${current ? ' session-current' : ''}" data-row="${row}">
    <button class="node-session" data-row="${row}" aria-label="${sessionAction(a)}"${current ? ' aria-current="true"' : ''}
      title="${esc(`${s.tag} · ${a.title} · ${where(a)}${current ? HERE_TITLE : ''}`)}">
      ${icon(a.state)}${originMark(a.origin ?? 'unknown')}
      <span class="title trunc">${esc(a.title)}</span>
      ${isNew(a, isSeen) ? NEW : ''}<span class="ago">${ago(a.since)}</span>
    </button>
    ${showWorkspace ? workspaceLink(a, a.workspace, 'wt-name') : ''}
    ${prLine(a)}
  </article>`
}

function office(o: View['offices'][number]): string {
  const color = o.needsYou ? 'var(--c-waiting)' : o.working ? 'var(--c-working)' : 'var(--c-done)'
  const toReview = o.fresh - o.needsYou
  const parts = [
    o.needsYou ? `${o.needsYou} waiting` : '',
    toReview ? `${toReview} to review` : '',
    o.working ? `${o.working} working` : '',
    o.seen ? `${o.seen} seen` : ''
  ].filter(Boolean)
  const [first] = o.sessions
  const sharedWorkspace = first && o.sessions.every((a) => a.workspaceId === first.workspaceId)
  return `<div class="office${o.needsYou ? ' hot' : ''}" data-office>
    <div class="office-head">
      <span class="office-icon" style="--c:${color}">${initial(o.project)}</span>
      <div class="trunc">${sharedWorkspace
        ? workspaceLink(first, o.project, 'office-workspace')
        : `<b class="trunc">${esc(o.project)}</b>`}<small>${parts.join(' · ')}</small></div>
    </div>
    ${o.sessions.map((a) => node(a, canBeSeen(a) && !!seen[seenKey(a)], !sharedWorkspace || a.workspace !== o.project)).join('')}
  </div>`
}

function item(a: AgentRow, isSeen = false, showProviderName = false): string {
  const s = STATE[a.state]
  const age = ago(a.since)
  const detail =
    a.state === 'working'
      ? a.activity
      : a.state === 'idle'
        ? 'Idle at the prompt'
        : a.lastMessage
          ? `“${a.lastMessage}”`
          : null
  const row = rowId(a)
  const current = isSelectedSession(a)
  return `<article class="item${live(a.state, isSeen)}${current ? ' session-current' : ''}" style="--c:${s.color}" data-row="${row}">
    <button class="top item-session" data-row="${row}" title="${sessionAction(a)}" aria-label="${sessionAction(a)}"${current ? ' aria-current="true"' : ''}>
      ${icon(a.state)}<span class="tag">${s.tag}</span>
      <span class="title trunc">${esc(a.title)}</span>
    </button>
    ${workspaceLink(a, where(a), 'sub', (showProviderName ? providerName(a.agent) : '') + FOLDER_OPEN)}
    <span class="item-meta">
      ${age ? `<span class="ago">${age}</span><span class="meta-divider" aria-hidden="true">｜</span>` : ''}
      ${originMark(a.origin ?? 'unknown', true)}
    </span>
    ${prLine(a)}
    ${detail ? `<div class="msg trunc">${esc(detail)}</div>` : ''}
  </article>`
}

function sessionRows(items: AgentRow[], empty: string, showProviderName = false): string {
  return items.length ? items.map((a) => item(a, false, showProviderName)).join('') : `<div class="empty">${empty}</div>`
}

function list(title: string, items: AgentRow[], empty: string): string {
  return `<h2><span>${title}</span><span>${items.length}</span></h2>${sessionRows(items, empty)}`
}

function seenList(view: Queues): string {
  if (!view.looked.length) return ''
  return `<details><summary><h2><span>Opened, already seen</span><span>${view.looked.length}</span></h2></summary>
    ${view.looked.map((a) => item(a, true)).join('')}</details>`
}

const PR_STATE: Record<string, [string, string]> = {
  draft: ['draft', 'var(--muted)'],
  open: ['open', 'var(--c-working)'],
  merged: ['merged', 'var(--c-done)'],
  closed: ['closed', 'var(--muted)']
}
const CHECKS: Record<string, string> = {
  success: 'var(--c-done)',
  failure: 'var(--c-blocked)',
  pending: 'var(--c-waiting)',
  neutral: 'var(--muted)'
}

function prChips(pr: NonNullable<WorktreeRow['pr']>): string[] {
  const [text, color] = PR_STATE[pr.state.toLowerCase()] ?? [pr.state, 'var(--muted)']
  const chips = [`<span class="chip c" style="--c:${color}">PR #${pr.number} ${esc(text)}</span>`]
  if (pr.checks && pr.total)
    chips.push(`<span class="chip c" style="--c:${CHECKS[pr.checks]}">checks ${pr.passed}/${pr.total}</span>`)
  return chips
}

function agentChips(w: WorktreeRow): string[] {
  const chips: string[] = []
  if (w.agentsWaiting)
    chips.push(`<span class="chip c" style="--c:var(--c-waiting)"><span class="dot"></span>${w.agentsWaiting} waiting</span>`)
  if (w.agentsWorking)
    chips.push(`<span class="chip c" style="--c:var(--c-working)">${icon('working')}${w.agentsWorking} working</span>`)
  return chips
}

function worktree(w: WorktreeRow): string {
  // The project is the group's header, so only a branch that differs from the name is worth repeating.
  const sub = w.branch && w.branch !== w.name ? w.branch : ''
  const chips = [...(w.pr ? prChips(w.pr) : []), ...agentChips(w)]
  return `<button class="wt${isHere(w.workspaceId)}" data-ws="${esc(w.workspaceId)}"${
    w.workspaceId === here ? ` title="${esc(w.name + HERE_TITLE)}"` : ''
  }>
    <div class="top"><span class="name trunc">${esc(w.name)}</span><span class="ago">${ago(w.lastActivityAt)}</span></div>
    ${sub ? `<div class="muted trunc">${esc(sub)}</div>` : ''}
    ${chips.length ? `<div class="chips">${chips.join('')}</div>` : ''}
  </button>`
}

// ---------- views ----------

const NO_INTERVENTION = 'No sessions need your attention.'
const NO_WORKING = 'No active agents.'

function queueSourceFilter(): string {
  return `<details id="queue-source-filter" class="queue-source-filter">
    <summary id="queue-source-trigger" class="queue-source-trigger" data-source-focus>
      <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M2 3h12L9.5 8v3.4l-3 1.6V8z"/></svg>
      <span>Filter</span>${hiddenOrigins.size ? `<span class="filter-count" title="${hiddenOrigins.size} sources hidden">${hiddenOrigins.size}</span>` : ''}
    </summary>
    <fieldset class="queue-source-options">
      <legend>Session sources</legend>
      ${SESSION_ORIGINS.map((origin) => `<label class="queue-source-option">
        <input id="source-${origin}" type="checkbox" data-queue-origin="${origin}" data-source-focus${hiddenOrigins.has(origin) ? '' : ' checked'}>
        ${originMark(origin)}<span>${origin === 'automation' ? 'Automation' : ORIGINS[origin].label}</span>
      </label>`).join('')}
      <button id="queue-source-reset" class="queue-source-reset" data-source-focus>Show all sources</button>
    </fieldset>
  </details>`
}

function todoItems(view: Queues): AgentRow[] {
  return newestFirst ? view.toReview : [...view.toReview].reverse()
}

function todoSort(): string {
  const action = newestFirst ? 'Sort To do oldest first' : 'Sort To do newest first'
  const arrow = newestFirst ? 'M11 3v9m-2.5-2.5 2.5 2.5 2.5-2.5' : 'M11 12V3m-2.5 2.5L11 3l2.5 2.5'
  return `<button type="button" id="queue-sort" class="queue-source-trigger" title="${action}" aria-label="${action}" data-queue-sort data-source-focus>
    <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"><path d="M2 4h5M2 8h4M2 12h2 ${arrow}"/></svg>
  </button>`
}

function overviewQueue(view: View): string {
  const queues: Record<QueueFilter, { label: string; items: AgentRow[]; empty: string }> = {
    'needs-you': { label: 'Waiting on you', items: view.needsYou, empty: NO_INTERVENTION },
    todo: { label: 'To do', items: todoItems(view), empty: 'Nothing new to check.' },
    working: { label: 'Working', items: view.working, empty: NO_WORKING }
  }
  const current = queues[queueFilter]
  const visible = (id: QueueFilter): AgentRow[] => id === 'needs-you' ? queues[id].items :
    queues[id].items.filter((row) => !hiddenOrigins.has(row.origin ?? 'unknown'))
  const matching = visible(queueFilter)
  const preview = queueFilter === 'todo' && !hiddenOrigins.size
  const displayed = preview ? matching.slice(0, 6) : matching
  const empty = queueFilter !== 'needs-you' && hiddenOrigins.size === SESSION_ORIGINS.length
    ? 'No sources selected.'
    : current.items.length ? 'No sessions match the selected sources.' : current.empty
  return `<section id="overview-queue" aria-labelledby="queue-heading">
    <h2 id="queue-heading">What to do now</h2>
    <div class="queue-toolbar">
      <nav class="queue-tabs" role="tablist" aria-labelledby="queue-heading">
        ${QUEUE_FILTERS.map((id) => {
          const selected = id === queueFilter
          return `<button id="queue-${id}" role="tab" data-queue-filter="${id}" data-queue-tone="${id}" aria-controls="queue-results"
            aria-selected="${selected}" tabindex="${selected ? 0 : -1}">${queues[id].label}<span class="n">${visible(id).length}</span></button>`
        }).join('')}
      </nav>
      ${queueFilter === 'needs-you' ? '' : `<div class="queue-tools">${queueFilter === 'todo' ? todoSort() : ''}${queueSourceFilter()}</div>`}
    </div>
    <div id="queue-results" role="tabpanel" data-queue-tone="${queueFilter}" aria-labelledby="queue-${queueFilter}" tabindex="0">
      ${sessionRows(displayed, empty, true)}
      ${preview && matching.length > 6 ? `<button class="hint" data-tab="sessions">See all ${matching.length} →</button>` : ''}
    </div>
    <p class="hint">Select a workspace name to open it, or a session to open its terminal.</p>
  </section>`
}

function overview(view: View, active: AgentRow | undefined): string {
  const k = view.kpis
  const legend = (['blocked', 'waiting', 'idle', 'done', 'working'] as RowState[])
    .map((s) => `<span>${icon(s)}${STATE[s].legend}</span>`)
    .join('')
  return `
    <div class="kpis">
      ${kpi('Waiting on you', view.needsYou.length, 'var(--c-waiting)', 'needs-you', attentionBreakdown(view.needsYou))}
      ${kpi('To do', view.toReview.length, 'var(--c-done)', 'todo')}
      ${kpi('Working', k.working, 'var(--c-working)', 'working')}
      ${kpi('Sessions', k.sessions, 'var(--c-done)')}
      ${kpi('Projects', k.projects, 'var(--c-done)')}
      ${kpi('Worktrees', k.worktrees, 'var(--muted)')}
    </div>
    <button class="chart-toggle" id="chart-toggle" aria-expanded="${chartExpanded}" aria-controls="chart" data-chart-toggle>
      <span class="chart-chevron" aria-hidden="true"></span><span>Project map</span>
      <span class="chart-count">${k.projects} project${k.projects === 1 ? '' : 's'} · ${k.sessions} session${k.sessions === 1 ? '' : 's'}</span>
    </button>
    <div class="chart" id="chart"${chartExpanded ? '' : ' hidden'}>
      <svg class="wires" id="wires"></svg>
      <div class="me" id="me"><span class="badge">YOU</span>
        <div><b>You · in command</b><small>${k.sessions} open session${k.sessions === 1 ? '' : 's'}</small></div></div>
      ${
        view.offices.length
          ? `<div class="offices">${view.offices.map(office).join('')}</div>`
          : `<div class="empty">No open sessions.</div>`
      }
      <div class="legend">${legend}</div>
    </div>
    ${active ? `<section class="current-session" aria-labelledby="current-session-heading">
      <h2 id="current-session-heading">Current Session</h2>
      ${item(active, false, true)}
    </section>` : ''}
    ${overviewQueue(view)}`
}

function sessions(view: Queues): string {
  return `
    ${list('Waiting on you', view.needsYou, NO_INTERVENTION)}
    ${view.toReview.length ? list('To do', todoItems(view), '') : ''}
    ${list('Working', view.working, NO_WORKING)}
    ${seenList(view)}`
}

function worktreeGroup(g: ProjectWorktrees): string {
  const color = g.waiting ? 'var(--c-waiting)' : g.working ? 'var(--c-working)' : 'var(--muted)'
  const parts = [
    `${g.worktrees.length} worktree${g.worktrees.length === 1 ? '' : 's'}`,
    g.waiting ? `${g.waiting} waiting` : '',
    g.working ? `${g.working} working` : ''
  ].filter(Boolean)
  return `<section class="wt-group${g.waiting ? ' hot' : ''}">
    <div class="office-head wt-head">
      <span class="office-icon" style="--c:${color}">${initial(g.project)}</span>
      <div class="trunc"><b class="trunc">${esc(g.project)}</b><small>${parts.join(' · ')}</small></div>
    </div>
    ${g.worktrees.map(worktree).join('')}
  </section>`
}

function worktrees(s: Snapshot): string {
  const groups = groupWorktrees(s.worktrees)
  return `<h2><span>Worktrees by project</span><span>${s.worktrees.length}</span></h2>${groups.map(worktreeGroup).join('')}`
}

function prItem(w: PrRow, color: string, dim = false): string {
  const chips = [...prChips(w.pr), ...agentChips(w)]
  return `<button class="item${dim ? ' seen' : ''}" style="--c:${color}" data-ws="${esc(w.workspaceId)}" title="${esc(w.pr.title)}">
    <div class="top"><span class="title trunc">${esc(w.pr.title)}</span><span class="ago">${ago(w.lastActivityAt)}</span></div>
    <div class="sub trunc">${esc(where({ project: w.project, workspace: w.name }))}</div>
    <div class="chips">${chips.join('')}</div>
  </button>`
}

function prList(title: string, items: PrRow[], color: string): string {
  if (!items.length) return ''
  return `<h2><span>${title}</span><span>${items.length}</span></h2>${items.map((w) => prItem(w, color)).join('')}`
}

function prs(view: View): string {
  const p = view.prs
  const finished = p.finished.length
    ? `<details><summary><h2><span>Merged or closed</span><span>${p.finished.length}</span></h2></summary>
      ${p.finished.map((w) => prItem(w, 'var(--line)', true)).join('')}</details>`
    : ''
  if (!p.active && !finished) return `<div class="empty">No pull requests in your worktrees.</div>`
  return `
    ${prList('Checks failing', p.failing, 'var(--c-blocked)')}
    ${prList('Checks running', p.pending, 'var(--c-waiting)')}
    ${prList('Ready for review', p.ready, 'var(--c-done)')}
    ${prList('Drafts', p.drafts, 'var(--muted)')}
    ${p.active ? '' : `<div class="empty">No open pull requests.</div>`}
    ${finished}
    <p class="hint">Click a PR → open its worktree.</p>`
}

function headerSettings(): string {
  const label = localized('Settings', '设置')
  return `<details id="header-settings" class="header-settings">
    <summary id="settings-trigger" class="header-control" data-settings-focus aria-label="${label}" title="${label}">
      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9.5 3h5l.6 2.8 1.5.9 2.7-.9 2.5 4.3-2.1 1.9v1.8l2.1 1.9-2.5 4.3-2.7-.9-1.5.9-.6 2h-5l-.6-2-1.5-.9-2.7.9-2.5-4.3 2.1-1.9V12l-2.1-1.9 2.5-4.3 2.7.9 1.5-.9L9.5 3Z"/><circle cx="12" cy="12.9" r="3"/>
      </svg>
    </summary>
    <fieldset class="header-settings-menu">
      <legend>${label}</legend>
      <label>${localized('Guide language', '引导语言')}
        <select id="settings-guide-language" data-settings-focus>
          <option lang="en" value="en"${tourLanguage === 'en' ? ' selected' : ''}>English</option>
          <option lang="zh-CN" value="zh-CN"${tourLanguage === 'zh-CN' ? ' selected' : ''}>简体中文</option>
        </select>
      </label>
      <label><input type="checkbox" id="settings-map-expanded" data-settings-focus${chartExpandedByDefault ? ' checked' : ''}>
        ${localized('Expand Project Map on open', '打开时展开项目图')}
      </label>
    </fieldset>
  </details>`
}

function header(): string {
  const live = liveText()
  return `<header>
    <div class="brand">
      <img class="logo" src="./pit-wall-plus.png" width="27" height="27" alt="">
      <span class="brand-name">PIT WALL</span><span class="brand-edition">PLUS</span>
    </div>
    <div class="header-actions">
      <div class="live${live.ok ? '' : ' off'}" id="live" title="${esc(live.text)}" aria-label="${esc(live.text)}"><span class="dot"></span><span class="live-state">${live.ok ? 'live' : 'offline'}</span><span class="live-detail">${esc(live.text)}</span></div>
      <div class="header-controls">
        <button class="header-control" id="tour-trigger" type="button" aria-haspopup="dialog" aria-label="${localized('Open quick tour', '打开新手引导')}" title="${localized('Quick tour', '新手引导')}"${snap ? '' : ' disabled'}>?</button>
        ${headerSettings()}
        <button class="header-control github-star" id="github-star" type="button" aria-label="${localized('Star Pit Wall Plus on GitHub', '在 GitHub 为 Pit Wall Plus 点星')}" title="${localized('Star on GitHub', '在 GitHub 点星')}">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2.8 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5-4.7-4.6 6.5-.9L12 2.8Z"/></svg>
        </button>
      </div>
    </div>
  </header>`
}

function tabs(view: View): string {
  const t = (id: Tab, label: string, n?: number) =>
    `<button role="tab" data-tab="${id}" aria-selected="${tab === id}">${label}${n !== undefined ? `<span class="n">${n}</span>` : ''}</button>`
  return `<nav id="panel-tabs" role="tablist">${t('overview', 'Overview')}${t('sessions', 'Sessions', view.kpis.sessions)}${t('worktrees', 'Worktrees', view.kpis.worktrees)}${t('prs', 'PRs', view.prs.active)}${t('bots', 'Bots', view.bots.needsYou.length)}</nav>`
}

async function loadPanelPreferences(): Promise<void> {
  try {
    const [seenGuide, language, expandMap] = await Promise.all([
      orca.storage.get(TOUR_SEEN_KEY),
      orca.storage.get(TOUR_LANGUAGE_KEY),
      orca.storage.get(PROJECT_MAP_KEY)
    ])
    tourPending = seenGuide !== true
    if (language === 'en' || language === 'zh-CN') tourLanguage = language
    if (typeof expandMap === 'boolean') chartExpanded = chartExpandedByDefault = expandMap
  } catch {
    // When settings are unavailable, the guide can still be opened from the header.
  }
}

function highlightTourTarget(scroll: boolean): void {
  app.querySelector('.tour-target')?.classList.remove('tour-target')
  const { target, fallback } = tourSteps[tourStep]
  const element = app.querySelector(target) ?? (fallback ? app.querySelector(fallback) : null)
  if (!element) {
    tour.style.setProperty('--tour-top', '8px')
    return
  }
  element.classList.add('tour-target')
  let area = element.getBoundingClientRect()
  if (scroll && (area.top < 8 || area.bottom > window.innerHeight - 8)) {
    element.scrollIntoView({ block: 'start' })
    area = element.getBoundingClientRect()
  }
  const height = tour.offsetHeight
  const below = area.bottom + 10
  const above = area.top - height - 10
  const bottom = Math.max(8, window.innerHeight - height - 8)
  const top = below <= bottom ? below : above >= 8 ? above : bottom
  tour.style.setProperty('--tour-top', `${Math.max(8, top)}px`)
}

function showTourStep(): void {
  tour.lang = tourLanguage
  tourLanguages.setAttribute('aria-label', localized('Guide language', '引导语言'))
  tourLanguages.querySelectorAll('button').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.value === tourLanguage))
  })
  tourTitle.textContent = tourSteps[tourStep].title()
  tourText.textContent = tourSteps[tourStep].text()
  tourProgress.textContent = localized(`Quick tour · ${tourStep + 1} of ${tourSteps.length}`, `新手引导 · ${tourStep + 1} / ${tourSteps.length}`)
  tourBack.textContent = localized('Back', '上一步')
  tourBack.disabled = tourStep === 0
  tourSkip.textContent = localized('Skip', '跳过')
  tourNext.textContent = tourStep === tourSteps.length - 1 ? localized('Done', '完成') : localized('Next', '下一步')
  highlightTourTarget(true)
}

function startTour(): void {
  tourPending = false
  tourStep = 0
  tourReturnTab = tab
  tourScroll = window.scrollY
  if (tab !== 'overview') {
    tab = 'overview'
    render()
  }
  tour.showModal()
  showTourStep()
  tourNext.focus({ preventScroll: true })
}

function closeTour(): void {
  tour.close()
  app.querySelector('.tour-target')?.classList.remove('tour-target')
  if (tab !== tourReturnTab) {
    tab = tourReturnTab
    render()
  }
  window.scrollTo(0, tourScroll)
  document.getElementById('tour-trigger')?.focus({ preventScroll: true })
  void orca.storage.set(TOUR_SEEN_KEY, true).catch(() => console.warn('[pit-wall] could not save guide preference'))
}

tourBack.addEventListener('click', () => {
  tourStep--
  showTourStep()
  if (tourBack.disabled) tourNext.focus({ preventScroll: true })
})
tourNext.addEventListener('click', () => {
  if (tourStep === tourSteps.length - 1) closeTour()
  else {
    tourStep++
    showTourStep()
  }
})
tourSkip.addEventListener('click', closeTour)
function setTourLanguage(language: string | undefined): void {
  if ((language !== 'en' && language !== 'zh-CN') || language === tourLanguage) return
  tourLanguage = language
  if (tour.open) showTourStep()
  render()
  tourLanguageSave = tourLanguageSave
    .then(async () => { await orca.storage.set(TOUR_LANGUAGE_KEY, language) })
    .catch(() => console.warn('[pit-wall] could not save guide language'))
}

tourLanguages.addEventListener('click', (event) => {
  setTourLanguage((event.target as HTMLElement).closest('button')?.value)
})
tour.addEventListener('cancel', (event) => {
  event.preventDefault()
  closeTour()
})
window.addEventListener('resize', () => {
  if (tour.open) highlightTourTarget(false)
})

/**
 * A redraw replaces the panel's HTML. One that lands between pressing and releasing the mouse removes
 * the element you pressed, so the click never fires and you have to click again. Redraws asked for
 * while the pointer is down wait until just after the click.
 */
let pressing = false
let redrawHeld = false

app.addEventListener('pointerdown', () => {
  pressing = true
})
for (const type of ['pointerup', 'pointercancel'] as const) {
  window.addEventListener(type, () => {
    if (!pressing) return
    pressing = false
    // The click fires after pointerup: redraw on the next task, once it has been handled.
    if (redrawHeld) setTimeout(render, 0)
    redrawHeld = false
  })
}

function render(): void {
  if (pressing) {
    redrawHeld = true
    return
  }
  draw()
}

function draw(): void {
  rows = new Map()
  prByWorkspace = new Map(snap ? snap.worktrees.flatMap((w) => (w.pr ? [[w.workspaceId, w.pr] as const] : [])) : [])
  if (!snap) {
    app.innerHTML = error
      ? `${header()}<div class="alert" style="--c:var(--c-blocked)">Could not read Orca: ${esc(error)}</div>`
      : `${header()}<p class="muted">Loading…</p>`
    return
  }
  const view = buildView(snap, seen)
  const active = [...snap.waiting, ...snap.working].find((row) => !row.botName && !row.botChat && isSelectedSession(row))
  here = active?.workspaceId ?? focusedWorkspace(snap, focus)
  const alerts = [
    error ? `<div class="alert" style="--c:var(--c-blocked)">${esc(error)}</div>` : '',
    snap.enrichmentError
      ? `<div class="alert" style="--c:var(--c-waiting)">No PRs or last messages: “orca worktree ps” failed.</div>`
      : ''
  ].join('')
  const body =
    tab === 'overview'
      ? overview(view, active)
      : tab === 'sessions'
        ? sessions(view)
        : tab === 'worktrees'
          ? worktrees(snap)
          : tab === 'prs'
            ? prs(view)
            : sessions(view.bots)
  // Keep the reader where they were across the 5 s redraws.
  const y = window.scrollY
  const openDetails = !!app.querySelector('details[open]:not(.queue-source-filter, .header-settings)')
  const openedSourceFilter = !!app.querySelector('.queue-source-filter[open]')
  const settingsOpen = !!app.querySelector('.header-settings[open]')
  const focusedControl = document.activeElement?.closest<HTMLElement>(
    '[data-queue-filter], [data-queue-jump], [data-source-focus], [data-chart-toggle], [data-settings-focus], #tour-trigger, #github-star'
  )
  // Every animation shares one clock, so a redraw continues them instead of restarting them.
  document.documentElement.style.setProperty('--phase', `-${Date.now() % ANIM_MS}ms`)
  app.innerHTML = header() + tabs(view) + alerts + body
  if (openDetails) app.querySelector('details:not(.queue-source-filter, .header-settings)')?.setAttribute('open', '')
  if (openedSourceFilter) app.querySelector('.queue-source-filter')?.setAttribute('open', '')
  if (settingsOpen) app.querySelector('.header-settings')?.setAttribute('open', '')
  if (focusedControl) document.getElementById(focusedControl.id)?.focus({ preventScroll: true })
  window.scrollTo(0, y)
  layoutChart()
  flashSelection(active?.paneKey ?? null)
  if (tourPending) startTour()
  else if (tour.open) highlightTourTarget(false)
}

function flashSelection(pane: string | null): void {
  if (pane === highlightedPane) return
  highlightedPane = pane
  if (!pane || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  app.querySelectorAll('.session-current').forEach((card) => {
    if (!card.getClientRects().length) return
    card.animate([
      { boxShadow: 'inset 0 0 0 2px var(--c-selection)' },
      { boxShadow: 'inset 0 0 0 2px transparent' }
    ], { duration: 500, easing: 'ease-out' })
  })
}

/** Masonry for the project boxes, then the wires to them. */
function layoutChart(): void {
  if (!document.querySelector('#chart:not([hidden])')) return
  packOffices()
  drawWires()
}

const OFFICE_ROW_PX = 2
const OFFICE_GAP_PX = 12

/** Each project box spans as many grid rows as it is tall, so short ones don't stretch to a tall neighbour. */
function packOffices(): void {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>('[data-office]'))) {
    const rows = Math.ceil((el.getBoundingClientRect().height + OFFICE_GAP_PX) / OFFICE_ROW_PX)
    el.style.gridRowEnd = `span ${rows}`
  }
}

/** Curved wires from you to each project, as on an org chart. */
function drawWires(): void {
  const chart = document.getElementById('chart')
  const svg = document.getElementById('wires')
  const me = document.getElementById('me')
  if (!chart || !svg || !me) return
  const box = chart.getBoundingClientRect()
  const m = me.getBoundingClientRect()
  const x0 = m.left + m.width / 2 - box.left
  const y0 = m.bottom - box.top
  const paths = Array.from(chart.querySelectorAll<HTMLElement>('[data-office]')).map((el) => {
    const r = el.getBoundingClientRect()
    const x1 = r.left + r.width / 2 - box.left
    const y1 = r.top - box.top
    const mid = (y0 + y1) / 2
    return `<path d="M${x0},${y0} C${x0},${mid} ${x1},${mid} ${x1},${y1}" />`
  })
  svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`)
  svg.innerHTML = paths.join('')
}

// ---------- events ----------

function selectQueue(filter: QueueFilter, jump = false): void {
  queueFilter = filter
  render()
  document.getElementById(`queue-${filter}`)?.focus({ preventScroll: true })
  if (jump) document.getElementById('overview-queue')?.scrollIntoView({ block: 'start' })
}

app.addEventListener('click', (event) => {
  const clicked = event.target as HTMLElement
  if (clicked.closest('[data-queue-sort]')) {
    newestFirst = !newestFirst
    render()
    return
  }
  if (clicked.closest('#tour-trigger')) {
    startTour()
    return
  }
  if (clicked.closest('#github-star')) {
    openExternal(GITHUB_REPOSITORY, 'GitHub')
    return
  }
  const chartToggle = (event.target as HTMLElement).closest('[data-chart-toggle]')
  if (chartToggle) {
    chartExpanded = !chartExpanded
    render()
    return
  }
  if ((event.target as HTMLElement).closest('#queue-source-reset')) {
    setHiddenOrigins(new Set())
    return
  }
  // PR links, workspace links and session controls lead to three separate targets.
  const pr = (event.target as HTMLElement).closest<HTMLElement>('[data-pr]')
  if (pr?.dataset.pr) {
    openExternal(pr.dataset.pr, 'the PR')
    return
  }
  const target = (event.target as HTMLElement).closest<HTMLElement>(
    '[data-row],[data-ws],[data-tab],[data-queue-filter],[data-queue-jump]'
  )
  if (!target) return
  const nextQueue = target.dataset.queueJump ?? target.dataset.queueFilter
  if (nextQueue) {
    selectQueue(nextQueue as QueueFilter, !!target.dataset.queueJump)
  } else if (target.dataset.tab) {
    tab = target.dataset.tab as Tab
    if (tab === 'overview' && snap) queueFilter = queueAfterRefresh(queueFilter, null, snap)
    window.scrollTo(0, 0)
    render()
  } else if (target.dataset.row) {
    const row = rows.get(target.dataset.row)
    if (row) openRow(row)
  } else if (target.dataset.ws) {
    open(target.dataset.ws)
  }
})

app.addEventListener('change', (event) => {
  const input = event.target
  if (input instanceof HTMLSelectElement && input.id === 'settings-guide-language') {
    setTourLanguage(input.value)
    return
  }
  if (input instanceof HTMLInputElement && input.id === 'settings-map-expanded') {
    const expanded = input.checked
    chartExpanded = chartExpandedByDefault = expanded
    render()
    chartPreferenceSave = chartPreferenceSave
      .then(async () => { await orca.storage.set(PROJECT_MAP_KEY, expanded) })
      .catch(() => console.warn('[pit-wall] could not save project map preference'))
    return
  }
  if (!(input instanceof HTMLInputElement) || !input.dataset.queueOrigin) return
  const origin = input.dataset.queueOrigin as OriginFilter
  const next = new Set(hiddenOrigins)
  if (input.checked) next.delete(origin)
  else next.add(origin)
  setHiddenOrigins(next)
})

document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement
  if (!target.closest('.queue-source-filter')) {
    app.querySelector('.queue-source-filter[open]')?.removeAttribute('open')
  }
  if (!target.closest('.header-settings')) app.querySelector('.header-settings[open]')?.removeAttribute('open')
})

app.addEventListener('keydown', (event) => {
  const popup = (event.target as HTMLElement).closest<HTMLDetailsElement>('.queue-source-filter[open], .header-settings[open]')
  if (popup && event.key === 'Escape') {
    event.preventDefault()
    popup.open = false
    popup.querySelector('summary')?.focus()
    return
  }
  const current = (event.target as HTMLElement).closest<HTMLElement>('[data-queue-filter]')?.dataset.queueFilter
  if (!current) return
  const index = QUEUE_FILTERS.indexOf(current as QueueFilter)
  const next = {
    ArrowLeft: (index + QUEUE_FILTERS.length - 1) % QUEUE_FILTERS.length,
    ArrowRight: (index + 1) % QUEUE_FILTERS.length,
    Home: 0,
    End: QUEUE_FILTERS.length - 1
  }[event.key]
  if (next === undefined) return
  event.preventDefault()
  selectQueue(QUEUE_FILTERS[next])
})

new ResizeObserver(() => layoutChart()).observe(document.body)

/** "live · 13:58:02" while data is fresh; otherwise how old it is. */
function liveText(): { text: string; ok: boolean } {
  const stale = !lastOk || Date.now() - lastOk > 3 * REFRESH_MS
  if (error || stale) {
    return { text: lastOk ? `no data · last update ${short(lastOk, Date.now())} ago` : 'offline', ok: false }
  }
  return { text: `live · ${new Date().toLocaleTimeString('en-GB', { hour12: false })}`, ok: true }
}

setInterval(() => {
  const live = document.getElementById('live')
  if (!live) return
  const { text, ok } = liveText()
  live.classList.toggle('off', !ok)
  live.title = text
  live.setAttribute('aria-label', text)
  live.querySelector('.live-state')!.textContent = ok ? 'live' : 'offline'
  live.lastChild!.textContent = text
}, 1000)

setInterval(() => {
  if (document.visibilityState === 'visible') void refresh()
}, REFRESH_MS)

setInterval(() => void refreshSelection(), SELECTION_REFRESH_MS)
orca.plugin.on('selection.changed', (next) => {
  if (document.visibilityState !== 'visible') return
  selectionRevision++
  setSelection(next)
})
document.addEventListener('visibilitychange', () => void refreshSelection())

let debounce: ReturnType<typeof setTimeout> | undefined
orca.on('agent.status.changed', () => {
  clearTimeout(debounce)
  debounce = setTimeout(() => void refresh(), EVENT_DEBOUNCE_MS)
})
orca.on('workspace.changed', ({ context }) => {
  focus = context
  render()
  void refreshSelection()
})
orca.on('theme', () => layoutChart())
orca.storage.onDidChange(({ key }) => {
  if (key === SEEN_KEY) void loadSeen().then(render)
})

render()
void Promise.all([loadSeen(), loadHiddenOrigins(), loadPanelPreferences()]).then(refresh)
void refreshSelection()
