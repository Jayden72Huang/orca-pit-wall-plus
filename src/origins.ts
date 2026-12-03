import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { homedir, platform } from 'node:os'
import type { CliWorktree } from './model'
import type { SessionOrigin } from './protocol'

type Launch = {
  caller: string
  operation: string
  at: number
  workspace: string
  pane: string
}

type AutomationRun = {
  id: string
  createdAt: number
  workspaceId?: string | null
  terminalPaneKey?: string | null
}

type AutomationHistory = { runs: AutomationRun[]; nextCursor?: string | null }
type AutomationWorkspace = { id: string; automationProvenance?: { kind: string; automationRunId?: string } }

const CACHE_MS = 20_000

const LAUNCH_QUERY = `
  SELECT json_extract(row_json, '$.callerKey') AS caller,
         json_extract(row_json, '$.operationId') AS operation,
         json_extract(row_json, '$.operationTimestamp') AS at,
         json_extract(row_json, '$.outcome.launch.worktreeId') AS workspace,
         json_extract(row_json, '$.outcome.launch.outcome.paneKey') AS pane
  FROM agent_session_operations
  WHERE json_extract(row_json, '$.outcome.status') = 'succeeded'
    AND json_extract(row_json, '$.outcome.launch.outcome.kind') = 'terminal'
  ORDER BY at DESC
  LIMIT 512
`

function readJson(program: string, args: readonly string[]): Promise<unknown> {
  return new Promise((resolve) => {
    execFile(program, args, { timeout: 3000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
      try {
        resolve(error || !stdout.trim() ? null : JSON.parse(stdout))
      } catch {
        resolve(null)
      }
    })
  })
}

async function readLaunches(): Promise<Launch[]> {
  // Orca does not expose launch callers through its plugin API. Read only the local
  // macOS ledger fields used to identify a pane's successful launch.
  if (platform() !== 'darwin') return []
  const path = `${homedir()}/Library/Application Support/orca/agent-session-domain.db`
  const rows = await readJson('/usr/bin/sqlite3', ['-readonly', '-json', path, LAUNCH_QUERY])
  return Array.isArray(rows) ? rows as Launch[] : []
}

async function readAutomationHistory(bin: string): Promise<AutomationHistory | null> {
  const response = await readJson(bin, ['automations', 'runs', '--environment', 'local', '--limit', '100', '--json']) as
    { ok?: boolean; result?: AutomationHistory } | null
  return response?.ok && Array.isArray(response.result?.runs) ? response.result : null
}

async function readWorkspaceRunIds(bin: string): Promise<Map<string, string>> {
  const response = await readJson(bin, ['worktree', 'list', '--environment', 'local', '--json']) as
    { ok?: boolean; result?: { worktrees?: AutomationWorkspace[] } } | null
  const worktrees = response?.ok ? response.result?.worktrees : undefined
  const origins = new Map<string, string>()
  for (const workspace of worktrees ?? []) {
    const provenance = workspace.automationProvenance
    if (provenance?.kind === 'created-by-automation' && provenance.automationRunId) {
      origins.set(workspace.id, provenance.automationRunId)
    }
  }
  return origins
}

function automationOperation(run: AutomationRun): string {
  // Orca's automation caller shares the local CLI ledger namespace. A fresh launch
  // has this deterministic operation ID, even after the run clears its pane handle.
  const digest = createHash('sha256').update(JSON.stringify({ domain: 'automation:fresh-launch', runId: run.id })).digest('hex')
  return `${run.createdAt}-${digest.slice(0, 32)}`
}

function paneIn(workspace: string, pane: string): string {
  return JSON.stringify([workspace, pane])
}

export function originsForPanes(
  worktrees: CliWorktree[],
  launches: Launch[],
  automation: AutomationHistory | null,
  workspaceRuns: ReadonlyMap<string, string>
): Map<string, SessionOrigin> {
  const automaticLaunches = new Set(automation?.runs.map(automationOperation))
  const automationPanes = new Set(automation?.runs.flatMap((run) =>
    run.workspaceId && run.terminalPaneKey ? [paneIn(run.workspaceId, run.terminalPaneKey)] : []
  ))
  const originalAutomationPanes = new Set(automation?.runs.flatMap((run) =>
    run.workspaceId && run.terminalPaneKey && workspaceRuns.get(run.workspaceId) === run.id
      ? [paneIn(run.workspaceId, run.terminalPaneKey)] : []
  ))
  const oldestCoveredRun = automation?.nextCursor
    ? Math.min(Infinity, ...automation.runs.map((run) => run.createdAt))
    : 0
  const latestLaunch = new Map<string, Launch>()
  for (const launch of launches) {
    if (!launch.workspace || !launch.pane || !Number.isFinite(launch.at)) continue
    const key = paneIn(launch.workspace, launch.pane)
    const latest = latestLaunch.get(key)
    if (!latest || latest.at < launch.at) latestLaunch.set(key, launch)
  }

  const origins = new Map<string, SessionOrigin>()
  for (const workspace of worktrees) {
    if (workspace.hostId !== 'local') continue
    for (const agent of workspace.agents ?? []) {
      if (!agent.paneKey) continue
      const key = paneIn(workspace.worktreeId, agent.paneKey)
      const launch = latestLaunch.get(key)
      let origin: SessionOrigin | undefined
      if (launch && automaticLaunches.has(launch.operation)) origin = 'automation'
      else if (launch?.caller === 'trusted-local:desktop') origin = 'manual'
      else if (originalAutomationPanes.has(key) && !launch) origin = 'automation'
      else if (
        launch?.caller === 'trusted-local:runtime' && automation &&
        launch.at >= oldestCoveredRun && !automationPanes.has(key)
      ) origin = 'cli'
      if (origin) origins.set(key, origin)
    }
  }
  return origins
}

export function createOriginLookup() {
  let cached: {
    at: number
    launches: Launch[]
    automation: AutomationHistory | null
    workspaceRuns: Map<string, string>
  } | null = null
  return async (bin: string, worktrees: CliWorktree[]): Promise<void> => {
    if (!cached || Date.now() - cached.at >= CACHE_MS) {
      const [launches, automation, workspaceRuns] = await Promise.all([
        readLaunches(),
        readAutomationHistory(bin),
        readWorkspaceRunIds(bin)
      ])
      cached = { at: Date.now(), launches, automation, workspaceRuns }
    }
    const origins = originsForPanes(worktrees, cached.launches, cached.automation, cached.workspaceRuns)
    for (const workspace of worktrees) {
      for (const agent of workspace.agents ?? []) {
        if (agent.paneKey) agent.origin = origins.get(paneIn(workspace.worktreeId, agent.paneKey))
      }
    }
  }
}
