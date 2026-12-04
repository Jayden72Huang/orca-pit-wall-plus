# Pit Wall Plus

**English** · [简体中文](README.zh-CN.md)

An independent fork of [Pit Wall](https://github.com/Juanpe/orca-pit-wall) by Juanpe Catalán, based on upstream v0.4.2 and maintained by [Jayden72Huang](https://github.com/Jayden72Huang).

**Who is waiting on you. Who is working. Every worktree.**

<a name="installation"></a>

## Quick install

Requires **Orca Desktop 1.4.259 or later**. Open a terminal and follow these three steps.

1. **Install Pit Wall Plus.**

   ```sh
   orca plugin install Jayden72Huang/orca-pit-wall-plus@v0.5.1
   ```

2. **Review the permissions.** Orca prints a second install command with an `--approve` fingerprint. If you agree to the access it lists, run that exact command. [See what the plugin uses.](#permissions)
3. **Open the sidebar panel.**

   ```sh
   orca plugin open jayden72huang.pit-wall-plus --panel pit-wall-plus
   ```

[Download the ZIP](https://github.com/Jayden72Huang/orca-pit-wall-plus/archive/refs/tags/v0.5.1.zip) if you prefer a local copy. Extract it, then run `orca plugin install "/path/to/the/extracted/folder"` using the folder that contains `orca-plugin.json`.

To update an existing installation, run `orca plugin update jayden72huang.pit-wall-plus`.

<a name="usage"></a>

## Quick start

1. Open **Overview → What to do now**, below the project map. **Waiting on you** opens first when a session needs a response, **To do** shows completed results newest first, and **Working** shows active sessions.
2. Click a session to open it, or click its workspace path to open the workspace. Open **Bots**, beside **PRs**, for bot sessions and questions awaiting your answer.
3. Use the sort button next to **Filter** to reverse **To do**. Use **Filter** to show or hide session sources in **To do** and **Working**.

The first time you open the panel, a six-step guide points out the main controls. Skip it at any time or reopen it with **?**. Use **Settings** to set the guide language and choose whether the project map opens expanded. The **star** button opens the GitHub repository.

<a name="features"></a>

## 🌟 Features

Run a few coding agents at once and the hard part stops being the code. One
asked a question ten minutes ago, another needs permission, a third finished
and is sitting idle, and you only notice when you go looking.

Pit Wall Plus is a monitoring side panel for Orca that answers that at a glance.
It draws every open agent session as an org chart (you → projects →
sessions), each state with its own icon, and tells you what to do next. Built around
"one task = one worktree = one session".

Let's get back to work 🙂

- 🚦 **See every session's state:** permission, question, idle, done or working, each with its own icon and color. Only what needs you moves.
- 🗺 **Org chart:** you → projects → open sessions, with the projects that need you first.
- 🎯 **What to do now:** switch between To do, Waiting on you (permissions and questions), and Working. Filter by CLI, automation, manually created sessions, or unknown source.
- **Project map:** starts expanded. Collapse it from the header or change its default in Settings.
- **Session focus:** the current terminal session lights up briefly on selection and keeps an outline. Cards show provider names and clickable workspace paths.
- 👀 **Put seen sessions aside:** finished ones you already opened stop counting as pending, until the agent moves again.
- 😴 **Catch stuck agents:** sessions Orca still calls "working" but that were cut off show up as idle, waiting on you.
- 🌳 **Every worktree, by project:** branch, PR state, checks and how many agents wait or work there.
- 🔀 **PRs that need you:** failing checks first, then running, ready for review and drafts.
- ⚡️ **Live:** refreshes every 5 s and instantly when an agent changes state.
- 🎨 **Native look:** uses Orca's theme, light and dark.

<a name="panel-guide"></a>

## Panel guide

There are five tabs:

| Tab | What you get |
| --- | --- |
| 🗺 **Overview** | Six counters, the org chart and **What to do now** |
| 💬 **Sessions** | Everything waiting on you, everything working and, collapsed, the ones you already saw |
| 🌳 **Worktrees** | Every worktree grouped by project, most recent first, with branch, PR (`draft`, `open`, `merged`) and checks |
| 🔀 **PRs** | Every PR in your worktrees by what it needs: checks failing, checks running, ready for review, drafts and, collapsed, merged or closed |
| **Bots** | Bot sessions and open questions that need your response |

Each session's state reads from its icon:

| Icon | State |
| --- | --- |
| 🔒 shakes | Needs permission |
| **?** tilts | Asked a question |
| ● still | Idle at the prompt |
| ✓ + `NEW` | Done, until you open it |
| ••• bounce | Working |

With *Reduce motion* turned on in macOS, nothing moves.

- **Click a session** → focuses its terminal.
- **Click a session's `#123`** → opens its PR on GitHub. Only sessions whose
  worktree has a PR show it.
- **Click a worktree or a PR** → opens the worktree.
- **The worktree open in Orca** is marked with ▸ and a light fill, in the org
  chart and in Worktrees.
- **The header** says `● live · time`, and switches to `no data` if refreshing stops.

> 💡 Questions and permission prompts are never put aside as seen: they wait
> until you answer them.

<a name="how-it-works"></a>

## 🔍 How it works

- The plugin API (`workspace.list` with status and `agents.list` per
  workspace) is the source of truth: which worktrees and agents exist, and
  their state.
- What the API doesn't provide (PR and checks, session title, last message,
  tool in progress) the worker adds by running `orca worktree ps --json`
  (read-only, cached for 4 s). If that fails, the panel keeps working and
  warns that those details are missing.
- The worker includes active bot chats and checks for Bot items with `needs_you` status. It also recognizes explicit intervention markers in the latest completed reply, even when Orca reports the turn as done.
- **Idle:** the API sometimes still says "working" after a session was cut
  off without telling Orca (Esc, Ctrl-C, a half-finished exit). If
  `orca worktree ps` doesn't see that agent working, Pit Wall shows it as
  idle in To do.
- **Background tasks:** Orca also keeps a session "working" while it watches
  a background task, even one that never ends, such as Claude Code's watch on
  an artifact it published. When the agent's own turn is over, Pit Wall shows
  what that turn says: done, a question or a permission. While a subagent
  it launched is still working, the session stays in Working and shows
  what that subagent is doing.

<a name="permissions"></a>

## 🔒 Permissions

Session focus and launch history use Orca profile databases on macOS, opened with read-only SQLite queries. When those records are unavailable, the panel still loads and sources without verified metadata show as Unknown. Session and workspace data are processed locally.

| Access | Why |
| --- | --- |
| `trusted-worker` | Its own Node process, to read Orca and run `orca worktree ps` |
| `workspace:read` | List your worktrees and the agents in them |
| `agent:read` | Refresh the moment an agent changes state |
| `workspace:write` | Only `terminal.focus` and `workspace.open`, when you click |
| `storage:own` | Seen sessions and source filter preferences in the plugin's own storage |

The panel opens terminals, workspaces, and GitHub PR links when you select them. Disable it with
`orca plugin disable jayden72huang.pit-wall-plus`, or remove it with
`orca plugin uninstall jayden72huang.pit-wall-plus`, which also deletes its folder.

<a name="contributing"></a>

## ❤️ Contributing

Found a bug? Want another view? I'd love to hear about it.

- [Open an issue](https://github.com/Jayden72Huang/orca-pit-wall-plus/issues) with a screenshot.
- Suggest an improvement or send a pull request.

To work on it, load this folder as a development plugin:

```sh
orca plugin dev watch . --check --shot .orca/shots   # load and reload on save
orca plugin test . --json                             # src/*.test.ts
orca plugin shot local.pit-wall-plus --width 320 --json    # screenshot of the panel
orca plugin dev request . snapshot --json             # what the worker sends the panel
npx -p typescript tsc -p .                            # types (after `orca plugin types .`)
```

| File | What it does |
| --- | --- |
| `src/model.ts` | Joins API and CLI data and sorts the sections (pure, tested in `model.test.ts`) |
| `src/view.ts` | Groups by project, separates new from seen and sorts PRs (pure, tested in `view.test.ts`) |
| `src/worker.ts` | Reads Orca and answers `snapshot` and `open` |
| `panel/index.html`, `panel/app.ts` | The panel: HTML, CSS and the SVG org chart |

When you're done, `orca plugin dev unload .` removes the development copy.

## 👨🏻‍💻 Author

Original Pit Wall by [Juanpe Catalán](https://github.com/Juanpe). Pit Wall Plus maintained by [Jayden72Huang](https://github.com/Jayden72Huang).

<a name="license"></a>

## 👮🏻 License

Pit Wall Plus is available under the [MIT license](LICENSE).

## Thanks

Thank you to [Juanpe Catalán](https://github.com/Juanpe) for building and sharing [Pit Wall](https://github.com/Juanpe/orca-pit-wall). It's been genuinely useful in my day-to-day Orca workflow, especially when I have several agents running and need to see which ones need my attention.

Pit Wall Plus builds on that idea. I added a few details I often look for, such as how a session was launched and which provider it uses, along with separate **To do**, **Waiting on you**, and **Working** views.
