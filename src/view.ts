// What the visual panel draws, worked out from a snapshot and the sessions already seen.
// Pure, so src/view.test.ts can check it without a browser.
import type { AgentRow, RowState, Snapshot, WorktreeRow } from './protocol'

export type Seen = Record<string, true>

/** Changes when the agent changes state, so a seen session that moves again is new again. */
export const seenKey = (a: AgentRow): string => `${a.terminalId ?? a.sessionId ?? a.key}|${a.state}|${a.since}`

/** Only finished or idle sessions can be put aside; a question or a permission still waits. */
export const canBeSeen = (a: AgentRow): boolean => a.state === 'done' || a.state === 'idle'

const needsIntervention = (a: AgentRow): boolean => a.state === 'blocked' || a.state === 'waiting'
const belongsToBot = (a: AgentRow): boolean => !!(a.botName || a.botChat)
const needsMainQueue = (a: AgentRow): boolean => !belongsToBot(a) && needsIntervention(a)

export type QueueFilter = 'needs-you' | 'todo' | 'working'

export function queueAfterRefresh(current: QueueFilter, previous: Snapshot | null, next: Snapshot): QueueFilter {
  const pending = next.waiting.filter(needsMainQueue)
  if (!pending.length) {
    if (current !== 'needs-you') return current
    const previouslyPending = new Set(previous?.waiting.filter(needsMainQueue).map((row) => row.sessionId ?? row.key))
    return next.working.some((row) => !belongsToBot(row) && previouslyPending.has(row.sessionId ?? row.key))
      ? 'working' : 'todo'
  }
  const known = new Set(previous?.waiting.filter(needsMainQueue).map((row) => row.key))
  return pending.some((row) => !known.has(row.key)) ? 'needs-you' : current
}

/** Most urgent first within a project: permission, question, idle, done, working. */
const URGENCY: Record<RowState, number> = { blocked: 0, waiting: 1, idle: 2, done: 3, working: 4 }

export type Office = {
  project: string
  sessions: AgentRow[]
  fresh: number
  needsYou: number
  working: number
  seen: number
}

export type Queues = {
  fresh: AgentRow[]
  needsYou: AgentRow[]
  toReview: AgentRow[]
  looked: AgentRow[]
  working: AgentRow[]
}

export type View = Queues & {
  bots: Queues
  offices: Office[]
  prs: PrSections
  kpis: { fresh: number; working: number; idle: number; sessions: number; projects: number; worktrees: number }
}

export function buildView(snap: Snapshot, seen: Seen): View {
  const isSeen = (a: AgentRow) => canBeSeen(a) && seen[seenKey(a)] === true
  const queues = (waiting: AgentRow[], working: AgentRow[]): Queues => {
    const fresh = waiting.filter((a) => !isSeen(a))
    return { fresh, working, needsYou: fresh.filter(needsIntervention), looked: waiting.filter(isSeen),
      toReview: fresh.filter(canBeSeen).sort((a, b) => b.since - a.since) }
  }
  const waiting = snap.waiting.filter((a) => !belongsToBot(a))
  const main = queues(waiting, snap.working.filter((a) => !belongsToBot(a)))
  const bots = queues(snap.waiting.filter(belongsToBot), snap.working.filter(belongsToBot))

  const byProject = new Map<string, Office>()
  for (const a of [...waiting, ...main.working]) {
    let office = byProject.get(a.project)
    if (!office) {
      office = { project: a.project, sessions: [], fresh: 0, needsYou: 0, working: 0, seen: 0 }
      byProject.set(a.project, office)
    }
    office.sessions.push(a)
    if (a.state === 'working') office.working++
    else if (isSeen(a)) office.seen++
    else {
      office.fresh++
      if (needsIntervention(a)) office.needsYou++
    }
  }
  const offices = [...byProject.values()]
  for (const o of offices) {
    o.sessions.sort((a, b) => {
      const seenA = isSeen(a) ? 1 : 0
      const seenB = isSeen(b) ? 1 : 0
      return seenA - seenB || URGENCY[a.state] - URGENCY[b.state] || a.since - b.since
    })
  }
  // Projects with prompts first, then unread results, then running sessions.
  offices.sort(
    (a, b) =>
      Number(b.needsYou > 0) - Number(a.needsYou > 0) ||
      Number(b.fresh > 0) - Number(a.fresh > 0) ||
      Number(b.working > 0) - Number(a.working > 0) ||
      b.sessions.length - a.sessions.length ||
      a.project.localeCompare(b.project)
  )

  return {
    ...main,
    bots,
    offices,
    prs: groupPrs(snap.worktrees),
    kpis: {
      fresh: main.fresh.length,
      working: main.working.length,
      idle: waiting.filter((a) => a.state === 'idle').length,
      sessions: waiting.length + main.working.length,
      projects: offices.length,
      worktrees: snap.worktrees.length
    }
  }
}

/** Drops keys of sessions that moved or closed, so the record does not grow forever. */
export function pruneSeen(snap: Snapshot, seen: Seen): Seen | null {
  const live = new Set(snap.waiting.map(seenKey))
  const keys = Object.keys(seen)
  const kept = keys.filter((k) => live.has(k))
  if (kept.length === keys.length) return null
  const next: Seen = {}
  for (const k of kept) next[k] = true
  return next
}

export type ProjectWorktrees = {
  project: string
  worktrees: WorktreeRow[]
  waiting: number
  working: number
}

/** Worktrees grouped by project: the most recently active project first, keeping the snapshot's order inside each. */
export function groupWorktrees(worktrees: WorktreeRow[]): ProjectWorktrees[] {
  const groups = new Map<string, ProjectWorktrees & { last: number }>()
  for (const w of worktrees) {
    let g = groups.get(w.project)
    if (!g) {
      g = { project: w.project, worktrees: [], waiting: 0, working: 0, last: 0 }
      groups.set(w.project, g)
    }
    g.worktrees.push(w)
    g.waiting += w.agentsWaiting
    g.working += w.agentsWorking
    g.last = Math.max(g.last, w.lastActivityAt ?? 0)
  }
  return [...groups.values()]
    .sort((a, b) => b.last - a.last || a.project.localeCompare(b.project))
    .map(({ last: _last, ...g }) => g)
}

export type PrRow = WorktreeRow & { pr: NonNullable<WorktreeRow['pr']> }

export type PrSections = {
  /** Checks failed: someone has to look. */
  failing: PrRow[]
  /** Checks still running. */
  pending: PrRow[]
  /** Open with checks green (or none): waiting for review or merge. */
  ready: PrRow[]
  drafts: PrRow[]
  /** Merged or closed: kept out of the count, collapsed in the panel. */
  finished: PrRow[]
  /** PRs still alive: every section but `finished`. */
  active: number
}

/**
 * The worktrees that have a PR, sorted by what they need from you. A PR linked from several
 * worktrees of one project shows once, on the most recently active (the snapshot's order).
 */
export function groupPrs(worktrees: WorktreeRow[]): PrSections {
  const out: PrSections = { failing: [], pending: [], ready: [], drafts: [], finished: [], active: 0 }
  const shown = new Set<string>()
  for (const w of worktrees) {
    if (!w.pr) continue
    const id = `${w.project}#${w.pr.number}`
    if (shown.has(id)) continue
    shown.add(id)
    const row = w as PrRow
    const state = w.pr.state.toLowerCase()
    if (state === 'merged' || state === 'closed') out.finished.push(row)
    else if (w.pr.checks === 'failure') out.failing.push(row)
    else if (w.pr.checks === 'pending') out.pending.push(row)
    else if (state === 'draft') out.drafts.push(row)
    else out.ready.push(row)
  }
  out.active = out.failing.length + out.pending.length + out.ready.length + out.drafts.length
  return out
}
