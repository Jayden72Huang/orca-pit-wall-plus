import { execFile } from 'node:child_process'
import { watch } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir, platform } from 'node:os'
import type { SessionSelection } from './protocol'

// The terminal list falls back to a visible terminal when a browser, editor or
// chat is selected. Read Orca's saved desktop selection so those tabs clear the glow.
const SELECTION_QUERY = `
  WITH current_workspace AS (
    SELECT json_extract(payload, '$') AS id
    FROM profile_state_document_parts
    WHERE domain = 'workspaceSession' AND part_key = json_array('activeWorktreeId')
  ),
  active_group_tab AS (
    SELECT w.id AS workspace_id, json_extract(g.value, '$.activeTabId') AS id
    FROM current_workspace w
    JOIN profile_state_document_parts groups
      ON groups.domain = 'workspaceSession' AND groups.part_key = json_array('tabGroups', w.id)
    JOIN profile_state_document_parts active_group
      ON active_group.domain = 'workspaceSession'
      AND active_group.part_key = json_array('activeGroupIdByWorktree', w.id)
    JOIN json_each(groups.payload) g
      ON json_extract(g.value, '$.id') = json_extract(active_group.payload, '$')
  ),
  active_terminal AS (
    SELECT a.workspace_id, json_extract(t.value, '$.entityId') AS tab_id
    FROM active_group_tab a
    JOIN profile_state_document_parts tabs
      ON tabs.domain = 'workspaceSession' AND tabs.part_key = json_array('unifiedTabs', a.workspace_id)
    JOIN json_each(tabs.payload) t
      ON json_extract(t.value, '$.id') = a.id AND json_extract(t.value, '$.contentType') = 'terminal'
  )
  SELECT w.id AS workspaceId,
         t.tab_id || ':' || COALESCE(json_extract(l.payload, '$.activeLeafId'),
           CASE WHEN json_extract(l.payload, '$.root.type') = 'leaf'
             THEN json_extract(l.payload, '$.root.leafId') END) AS paneKey
  FROM current_workspace w
  LEFT JOIN active_terminal t ON t.workspace_id = w.id
  LEFT JOIN profile_state_document_parts l
    ON l.domain = 'workspaceSession' AND l.part_key = json_array('terminalLayoutsByTabId', t.tab_id)
  WHERE w.id IS NOT NULL
`

async function selectionDatabase(): Promise<string | null> {
  if (platform() !== 'darwin') return null
  const appData = `${homedir()}/Library/Application Support/orca`
  const index: { activeProfileId?: string } = JSON.parse(await readFile(`${appData}/orca-profile-index.json`, 'utf8'))
  const profile = index.activeProfileId
  if (typeof profile !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(profile)) return null
  return `${appData}/profiles/${profile}/profile-state.db`
}

export async function watchSelectionWrites(onWrite: () => void): Promise<(() => void) | null> {
  const db = await selectionDatabase()
  if (!db) return null
  const slash = db.lastIndexOf('/')
  const name = db.slice(slash + 1)
  const watcher = watch(db.slice(0, slash), { persistent: false }, (_event, file) => {
    if (file === null || file === name || file === `${name}-wal`) onWrite()
  })
  watcher.on('error', () => watcher.close())
  return () => watcher.close()
}

export async function readSessionSelection(): Promise<SessionSelection | null> {
  const db = await selectionDatabase()
  if (!db) return null

  return new Promise((resolve) => {
    execFile('/usr/bin/sqlite3', ['-readonly', '-json', db, SELECTION_QUERY],
      { timeout: 1200, maxBuffer: 32 * 1024 }, (error, output) => {
        try {
          const row = !error && output.trim() ? JSON.parse(output)[0] : null
          if (typeof row?.workspaceId !== 'string') return resolve(null)
          resolve({ workspaceId: row.workspaceId, paneKey: typeof row.paneKey === 'string' ? row.paneKey : null })
        } catch {
          resolve(null)
        }
      })
  })
}
