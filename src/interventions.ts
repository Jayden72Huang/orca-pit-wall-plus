import { readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentRow, BotChat, Snapshot } from './protocol'
import { flatten, type CliWorktree } from './model'

type Intervention = {
  id: string
  title: string
  body: string
  state: 'waiting' | 'blocked'
  since: number
  worktreeId?: string
  sessionId?: string
  paneKey?: string
  workspaceLabel?: string
  botChat?: BotChat
  botName?: string
}

export type BotItemPage = {
  botId?: string
  botName?: string
  nextCursor?: string
  items?: {
    uid: string
    status: string
    title: string
    updatedAt: number
    description?: string
    chat?: { id?: string; title?: string }
    question?: { gist?: string; text?: string } | null
  }[]
}

const directory = join(homedir(), 'Library/Application Support/Orca/desktop-interventions')
const isWaiting = (state: string | undefined): state is 'waiting' | 'blocked' =>
  state === 'waiting' || state === 'blocked'

export function botInterventions(page: BotItemPage): Intervention[] {
  return (page.items ?? []).flatMap((item) => {
    if (item.status !== 'needs_you' || !page.botId || !item.chat?.id || !Number.isFinite(item.updatedAt)) return []
    return [{
      id: 'bot-item:' + item.uid,
      title: item.title,
      body: item.question?.gist || item.question?.text || item.description || 'Open the bot chat to review.',
      state: 'waiting',
      since: item.updatedAt,
      workspaceLabel: page.botName ?? item.chat.title,
      botChat: { botId: page.botId, chatId: item.chat.id },
      botName: page.botName
    }]
  })
}

function reportedIntervention(text: string | null | undefined): boolean {
  const status = text?.replace(/^\s*\x60{3}[\s\S]*?^\s*\x60{3}.*$/gm, '')
    .split(/\r?\n/).findLast((line) => /^\s*【状态\s*[:：][^】]+】\s*$/.test(line))
  return /^\s*【状态\s*[:：]\s*(?:介入|亲自操作)\s*】\s*$/.test(status ?? '')
}

export async function readInterventions(now: number, location = directory): Promise<Intervention[]> {
  if (!location) return []
  const files = await readdir(location).catch(() => [])
  const entries = await Promise.all(files.filter((file) =>
    /^orca-(?:desktop|intervention)-[a-f0-9]{28}\.json$/.test(file)).map(async (file) => {
    try {
      const item = JSON.parse(await readFile(join(location, file), 'utf8')) as Intervention
      if (item.id + '.json' === file && typeof item.title === 'string' && typeof item.body === 'string' &&
        isWaiting(item.state) && Number.isFinite(item.since) && item.since <= now) return item
    } catch {
      // The desktop relay can clear an item between listing and reading it.
    }
  }))
  return entries.filter((item): item is Intervention => !!item)
}

export function addInterventions(snapshot: Snapshot, worktrees: CliWorktree[], items: Intervention[]): Snapshot {
  const waiting = [...snapshot.waiting]
  const working = [...snapshot.working]
  const targetMatches = (row: AgentRow, item: { sessionId?: string; paneKey?: string; terminalId?: string }) =>
    item.sessionId && row.sessionId ? item.sessionId === row.sessionId :
      (!!item.paneKey && item.paneKey === row.paneKey) ||
      (!!item.terminalId && item.terminalId === row.terminalId)
  const workspaceFor = (worktree: CliWorktree | undefined, id?: string) => {
    const identity = worktree?.identity?.key
    return snapshot.worktrees.find((row) => row.workspaceId === id ||
      (!!identity && row.workspaceId === 'identity:' + identity))
  }

  // Include active prompts and explicit intervention requests missed by the terminal API.
  for (const worktree of worktrees) {
    for (const agent of worktree.agents ?? []) {
      const sessionId = agent.orcaSessionId?.replace(/^orca_session_id:/, '')
      const terminalId = agent.address?.startsWith('term_') ? agent.address : undefined
      const structuredChat = agent.address?.startsWith('orca_session_id:')
      const terminalOrChat = terminalId || structuredChat
      const nativeState = isWaiting(agent.state) ? agent.state : agent.mainAgent?.state
      const waitingState = terminalOrChat && isWaiting(nativeState) &&
        !agent.subagents?.some((child) => child.state === 'working') ? nativeState : undefined
      const reported = (agent.mainAgent?.state ?? agent.state) === 'done' && agent.state === 'done' &&
        reportedIntervention(agent.lastAssistantMessage)
      const chatState = structuredChat && (agent.state === 'working' || agent.state === 'done')
        ? agent.state : undefined
      const state = waitingState ?? (reported ? 'waiting' : chatState)
      if (!state || (!sessionId && !terminalId)) continue
      const target = { sessionId, terminalId, paneKey: agent.paneKey }
      const waitingIndex = waiting.findIndex((row) => targetMatches(row, target))
      const workingIndex = working.findIndex((row) => targetMatches(row, target))
      const existing = waiting[waitingIndex] ?? working[workingIndex]
      const since = agent.mainAgent?.stateStartedAt ?? agent.stateStartedAt
      const sameTurnReport = reported && (since === undefined || existing?.since === since)
      if (existing && !sameTurnReport && (since === undefined || existing.since >= since)) continue
      if (waitingIndex >= 0) waiting.splice(waitingIndex, 1)
      if (workingIndex >= 0) working.splice(workingIndex, 1)
      const workspace = workspaceFor(worktree, worktree.worktreeId)
      const rows = state === 'working' ? working : waiting
      rows.push({
        key: existing?.key ?? 'session:' + (sessionId ?? terminalId),
        state,
        since: since ?? snapshot.generatedAt,
        project: existing?.project ?? workspace?.project ?? worktree.displayName ?? 'Orca',
        workspace: existing?.workspace ?? workspace?.name ?? worktree.displayName ?? 'Orca',
        workspaceId: worktree.worktreeId,
        title: existing?.title ?? agent.conversationName ?? agent.taskTitle ?? workspace?.name ?? 'Orca',
        ...(agent.agentType ? { agent: agent.agentType } : {}),
        ...(worktree.bot ? { botName: worktree.bot } : {}),
        lastMessage: flatten(agent.lastAssistantMessage),
        activity: null,
        terminalId: terminalId ?? null,
        ...(sessionId ? { sessionId } : {}),
        ...(agent.paneKey ? { paneKey: agent.paneKey } : {}),
        ...(agent.origin ? { origin: agent.origin } : {})
      })
    }
  }

  for (const item of [...items].sort((a, b) => b.since - a.since)) {
    const sessionWorktree = item.sessionId === undefined ? undefined : worktrees.find((row) =>
      row.agents?.some((agent) => agent.orcaSessionId?.replace(/^orca_session_id:/, '') === item.sessionId))
    const worktree = sessionWorktree ?? worktrees.find((row) => row.worktreeId === item.worktreeId)
    const agent = worktree?.agents?.find((agent) =>
      item.sessionId && agent.orcaSessionId
        ? agent.orcaSessionId.replace(/^orca_session_id:/, '') === item.sessionId
        : !!item.paneKey && agent.paneKey === item.paneKey)
    const target = { ...item, terminalId: agent?.address?.startsWith('term_') ? agent.address : undefined }
    const waitingIndex = waiting.findIndex((row) => targetMatches(row, target))
    if (waitingIndex >= 0 && isWaiting(waiting[waitingIndex].state)) continue
    const workingIndex = working.findIndex((row) => targetMatches(row, target))
    const existing = waitingIndex >= 0 ? waiting[waitingIndex] : working[workingIndex]
    const currentState = agent?.mainAgent?.state ?? agent?.state
    const currentSince = agent?.mainAgent?.stateStartedAt ?? agent?.stateStartedAt
    // A reminder belongs to the turn that produced it. A newer turn supersedes it.
    const newerTurn = (state: string | undefined, since: number | undefined) =>
      (state === 'working' || state === 'done') && since !== undefined && since > item.since
    if (newerTurn(currentState, currentSince) || newerTurn(existing?.state, existing?.since)) continue
    const workspace = workspaceFor(worktree, item.worktreeId)
    const botName = item.botName ?? existing?.botName ?? worktree?.bot
    if (waitingIndex >= 0) waiting.splice(waitingIndex, 1)
    if (workingIndex >= 0) working.splice(workingIndex, 1)
    waiting.push({
      key: existing?.key ?? item.id,
      state: item.state,
      since: item.since,
      project: existing?.project ?? workspace?.project ?? worktree?.displayName ?? item.workspaceLabel ?? 'Orca',
      workspace: existing?.workspace ?? workspace?.name ?? worktree?.displayName ?? item.workspaceLabel ?? 'Orca',
      workspaceId: existing?.workspaceId ?? worktree?.worktreeId ?? item.worktreeId ?? '',
      title: item.title,
      ...(existing?.agent ? { agent: existing.agent } : {}),
      lastMessage: item.body,
      activity: null,
      terminalId: existing?.terminalId ?? target.terminalId ?? null,
      ...(item.sessionId ? { sessionId: item.sessionId } : existing?.sessionId ? { sessionId: existing.sessionId } : {}),
      ...(item.paneKey ? { paneKey: item.paneKey } : existing?.paneKey ? { paneKey: existing.paneKey } : {}),
      ...(item.botChat ? { botChat: item.botChat } : {}),
      ...(botName ? { botName } : {}),
      ...(existing?.origin ? { origin: existing.origin } : {})
    })
  }
  waiting.sort((a, b) => a.since - b.since)
  working.sort((a, b) => b.since - a.since)
  return { ...snapshot, waiting, working }
}
