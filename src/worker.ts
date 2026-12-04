// Pit Wall's worker. Read-only: it reads workspaces and agents through the plugin API and,
// for what the API does not expose (PRs, checks, session titles, last messages), runs
// `orca worktree ps --json`. The only action it takes is showing a workspace or terminal
// when the person clicks a row.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { homedir, platform } from 'node:os'
import { join } from 'node:path'
import { addInterventions, botInterventions, readInterventions, type BotItemPage } from './interventions'
import { buildSnapshot, type ApiWorkspace, type CliWorktree } from './model'
import { createOriginLookup } from './origins'
import { readSessionSelection, watchSelectionWrites } from './selection'
import type { SessionSelection, Snapshot } from './protocol'

declare const process: { env: Record<string, string | undefined> }

/** `PIT_WALL_ORCA_BIN` overrides where `orca` is looked up (the tests point it nowhere). */
function cliCandidates(): string[] {
  const override = process.env.PIT_WALL_ORCA_BIN
  return override ? [override] : ['orca', '/Applications/Orca.app/Contents/Resources/bin/orca']
}
const CLI_TIMEOUT_MS = 8000
/** The panel refreshes every few seconds; the CLI answer is reused within this window. */
const CLI_CACHE_MS = 4000
const BOT_CACHE_MS = 10000
const AGENT_CALLS_IN_PARALLEL = 6
const require = createRequire(import.meta.url)

type CliResult = { worktrees: CliWorktree[] | null; error: string | null }

function runCli<T>(bin: string, args: string[]): Promise<T> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      [...args, '--json'],
      { timeout: CLI_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return reject(error)
        try {
          const parsed = JSON.parse(stdout)
          if (!parsed?.ok) return reject(new Error(parsed?.error?.message ?? 'Orca CLI failed'))
          resolve(parsed.result as T)
        } catch (e) {
          reject(e)
        }
      }
    )
  })
}

async function revealSession(workspaceId: string, sessionId?: string, paneKey?: string): Promise<boolean> {
  if (platform() !== 'darwin' || (!sessionId && !paneKey)) return false
  try {
    // The plugin API focuses terminals. Structured chats use the bundled desktop runtime.
    const runtime = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/runtime'
    const { readMetadata } = require(join(runtime, 'profile/metadata.js'))
    const { sendRequest } = require(join(runtime, 'connection/transport.js'))
    const metadata = readMetadata(join(homedir(), 'Library/Application Support/Orca'))
    const revealPane = async (worktreeId: string, key?: string): Promise<boolean> => {
      const [tabId, leafId] = key?.split(':') ?? []
      if (!worktreeId || !tabId || !leafId) return false
      const response = await sendRequest(metadata, 'terminal.reveal', { worktreeId, tabId, leafId }, 4000)
        .catch(() => null)
      return response?.ok === true && response.result?.reveal?.navigated === true
    }
    if (await revealPane(workspaceId, paneKey)) return true
    if (!sessionId) return false

    // For a missing chat tab, publish it first. Publication alone does not focus the desktop.
    const opened = await sendRequest(metadata, 'agentSession.reveal', { sessionId }, 4000)
    if (!opened.ok || opened.result?.ok !== true) return false
    const located = await sendRequest(metadata, 'agent.show', { id: 'orca_session_id:' + sessionId }, 4000)
    const places: { worktreeId: string; paneKey?: string }[] = located.ok ? located.result?.places ?? [] : []
    const place = places.find((entry) => entry.worktreeId === opened.result.workspaceId)
    return !!place && await revealPane(place.worktreeId, place.paneKey)
  } catch {
    return false
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  })
  await Promise.all(lanes)
  return out
}

export default function activate(orca: OrcaWorkerApi): void {
  const addOrigins = createOriginLookup()
  let cliCache: { at: number; result: CliResult } | null = null
  let cliInFlight: Promise<CliResult> | null = null
  let botCache: { at: number; rows: ReturnType<typeof botInterventions> } | undefined
  let botInFlight: Promise<ReturnType<typeof botInterventions>> | undefined
  let selectionInFlight: Promise<SessionSelection | null> | null = null
  let lastSelection: SessionSelection | null = null
  let selectionWatch: (() => void) | null = null
  let startingSelectionWatch = false
  let selectionLease: ReturnType<typeof setTimeout> | undefined
  let selectionWrite: ReturnType<typeof setTimeout> | undefined
  let workingBin: string | null = null

  async function readCli(): Promise<CliResult> {
    let lastError = 'orca not found'
    for (const bin of workingBin ? [workingBin] : cliCandidates()) {
      try {
        const { worktrees = [] } = await runCli<{ worktrees?: CliWorktree[] }>(bin, ['worktree', 'ps'])
        workingBin = bin
        await addOrigins(bin, worktrees).catch(() => {})
        return { worktrees, error: null }
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e)
      }
    }
    workingBin = null
    orca.log(`orca worktree ps failed: ${lastError}`)
    return { worktrees: null, error: lastError }
  }

  async function cli(): Promise<CliResult> {
    if (cliCache && Date.now() - cliCache.at < CLI_CACHE_MS) return cliCache.result
    cliInFlight ??= readCli().finally(() => (cliInFlight = null))
    const result = await cliInFlight
    cliCache = { at: Date.now(), result }
    return result
  }

  async function readBotItems(bin: string): Promise<ReturnType<typeof botInterventions>> {
    const { bots } = await runCli<{ bots: { id: string }[] }>(bin, ['bot', 'list'])
    const rows = await mapLimit(bots, 4, async ({ id }) => {
      const items: ReturnType<typeof botInterventions> = []
      const args = ['bot', 'item', 'list', '--bot', id, '--status', 'needs_you', '--limit', '100']
      let cursor: string | undefined
      do {
        const page: BotItemPage = await runCli(bin, cursor ? [...args, '--cursor', cursor] : args)
        items.push(...botInterventions(page))
        cursor = page.nextCursor
      } while (cursor)
      return items
    })
    return rows.flat()
  }

  async function botItems(): Promise<ReturnType<typeof botInterventions>> {
    if (!workingBin || (botCache && Date.now() - botCache.at < BOT_CACHE_MS)) return botCache?.rows ?? []
    botInFlight ??= readBotItems(workingBin).then((rows) => {
      botCache = { at: Date.now(), rows }
      return rows
    }).catch((error: unknown) => {
      orca.log('Orca bot item list failed: ' + String(error))
      botCache = { at: Date.now(), rows: botCache?.rows ?? [] }
      return botCache.rows
    }).finally(() => { botInFlight = undefined })
    return botInFlight
  }

  async function workspaces(): Promise<ApiWorkspace[]> {
    const { workspaces } = await orca.host.call('workspace.list', { includeStatus: true })
    return mapLimit(workspaces, AGENT_CALLS_IN_PARALLEL, async (w) => {
      const answer = await orca.host
        .call('agents.list', { workspaceId: w.id })
        .catch(() => ({ agents: [] }))
      return {
        id: w.id,
        kind: w.kind,
        name: w.name,
        project: w.project,
        branch: w.branch,
        status: w.status ?? null,
        agents: answer.agents
      }
    })
  }

  orca.panels.handle('snapshot', async (): Promise<Snapshot> => {
    const now = Date.now()
    const enrichmentRead = cli()
    const [ws, enrichment, interventions, botRows] = await Promise.all([
      workspaces(), enrichmentRead, readInterventions(now, process.env.PIT_WALL_INTERVENTIONS_DIR), enrichmentRead.then(botItems)
    ])
    return addInterventions(buildSnapshot(ws, enrichment.worktrees, now, enrichment.error),
      enrichment.worktrees ?? [], [...interventions, ...botRows])
  })

  async function readAndPublishSelection(): Promise<SessionSelection | null> {
    selectionInFlight ??= readSessionSelection().catch(() => null).finally(() => (selectionInFlight = null))
    const next = await selectionInFlight
    if (next?.paneKey !== lastSelection?.paneKey || next?.workspaceId !== lastSelection?.workspaceId) {
      lastSelection = next
      orca.panels.post('selection.changed', next)
    }
    return next
  }

  function renewSelectionWatch(): void {
    clearTimeout(selectionLease)
    selectionLease = setTimeout(() => {
      selectionLease = undefined
      clearTimeout(selectionWrite)
      selectionWrite = undefined
      selectionWatch?.()
      selectionWatch = null
    }, 6500)
    if (selectionWatch || startingSelectionWatch) return
    startingSelectionWatch = true
    void watchSelectionWrites(() => {
      if (selectionWrite || !selectionLease) return
      selectionWrite = setTimeout(() => {
        selectionWrite = undefined
        void readAndPublishSelection()
      }, 160)
    }).then((stop) => {
      if (selectionLease) selectionWatch = stop
      else stop?.()
    }).catch(() => {}).finally(() => (startingSelectionWatch = false))
  }

  orca.panels.handle('selection', () => {
    renewSelectionWatch()
    return readAndPublishSelection()
  })

  orca.panels.handle('open', async ({ workspaceId, terminalId, sessionId, paneKey, botChat }) => {
    if (botChat) {
      await runCli(workingBin ?? cliCandidates()[0],
        ['bot', 'chats', 'open', botChat.chatId, '--bot', botChat.botId, '--focus'])
      return { ok: true }
    }
    if (terminalId) {
      try {
        const { focused } = await orca.host.call('terminal.focus', { terminalId })
        if (focused) return { ok: true }
      } catch (e) {
        orca.log(`terminal.focus failed, opening the workspace: ${String(e)}`)
      }
    }
    if (await revealSession(workspaceId, sessionId, paneKey)) return { ok: true }
    if (!workspaceId) return { ok: false }
    const { opened } = await orca.host.call('workspace.open', { workspaceId })
    return { ok: opened === true }
  })
}
