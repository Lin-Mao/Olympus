# Agora

A local desktop workspace for Claude Code and Codex, built around long-running conversations.

- **Chat**: talk to Claude or Codex, no folder needed. Read-only; the agent can search the web but cannot edit files or run commands.
- **Agent** sessions work on a goal in a folder, show each step, track a to-do list and list the files produced.
- **Terminals**: interactive Claude Code, Codex, or shell sessions side by side.
- **History**: browse and search sessions the CLIs saved on disk (`~/.claude/projects`, `~/.codex/sessions`), resume one in a terminal, or continue it in Agora.
- **Usage**: the status bar shows how much of your Claude and Codex plan limits you have used, and when each window resets.

Every chat and task keeps one agent process for as long as you talk to it. Messages you send while it is working wait in a queue and go out when the turn ends. When the agent wants to run a command, change a file, or ask you something, a card appears in the conversation and it waits for your answer. An idle agent is put to sleep after 30 minutes and wakes with the full conversation on your next message.

Agora uses the sign-ins you already have, so it runs on your existing subscriptions. It cannot read chats from the Claude or ChatGPT apps; those live on their servers.

## Projects and sessions

Use **New** for a standalone session or **+** beside a project for a session in that project. **Chat**, **Agent** and **Terminal** at the top use the current project. Search the sidebar by title, project, provider or folder with ⌘K or Ctrl+K. **History** also searches the contents of saved CLI transcripts.

- Use **+** beside **Projects** to create a project. A folder is optional. When present, it is the default for new agents and terminals. You can change the folder before starting an agent.
- Open **•••** beside a project to rename or pin it, edit its instructions, add notes, or import PDF and UTF-8 text files. Review the extracted text under each filename and trim it to fit the 64 KB project limit. PDF import reads selectable text only, without OCR or images. Files are snapshots. Re-import a file to update its copy. Agora sends instructions and knowledge to the selected model for each project chat and agent session. Changes apply from the next message. Terminal processes only inherit the working folder.
- Open **•••** beside a session to rename, pin or move it. Moving a session keeps its history and working directory, including any previous messages that mention project information. Start a fresh session to keep histories separate. Terminal entries last until closed. Claude Code and Codex can also record their own history.
- Existing chats and tasks appear under **Recents** until assigned. Deleting a project returns its sessions to Recents and keeps folders, files and Git branches on disk. Project settings and copies of imported text live in `projects.json` inside the app data directory.

### Parallel work

Agent turns in the same working directory take turns, even across projects. This check covers matching real paths in this app instance. It does not coordinate terminals, other programs, different directories that overlap, shared ports or databases.

For independent changes in a Git repository, select **Create an isolated Git worktree** when starting an agent. Pick the repository root and a new branch name. Agora runs `git worktree add -b` from the current HEAD, with a new folder beside the repository under `<repo>-worktrees/`. Uncommitted edits stay in the original folder. Review and merge the branches yourself. The worktree stays available after the session is removed.

## Run

```sh
npm install
npm start
```

Requires Node 20+. Claude conversations run on the Claude Agent SDK and the Claude Code runtime bundled with it; sign in once with `claude` in a terminal. Codex conversations need the `codex` CLI on your PATH (or set its path in Settings) and a `codex login`.

## How it talks to the agents

| | Claude | Codex |
|---|---|---|
| Channel | Claude Agent SDK `query()` with a streaming input queue | `codex app-server` (JSON-RPC over stdio) |
| Approvals | `canUseTool` callback | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` |
| Questions | `AskUserQuestion`, answered through `updatedInput.answers` | `item/tool/requestUserInput` |
| Stop | `interrupt()` (the session stays) | `turn/interrupt` |

## Permission levels

Tasks can change level at any time; chats are always read-only.

| Level | Claude | Codex |
|---|---|---|
| Ask me (default) | `default`: every command or edit asks | `untrusted` approvals, workspace-write sandbox |
| Edits allowed | `acceptEdits`: edits go ahead, commands ask | `on-request`, workspace-write sandbox |
| Auto | `auto` | `on-request` with `auto_review` |
| Full access | `bypassPermissions` | `never`, no sandbox |

## Usage readings

- Claude: limits reported during your conversations, plus `GET api.anthropic.com/api/oauth/usage` every 15 minutes using Claude Code's saved sign-in (macOS Keychain item `Claude Code-credentials`, else `~/.claude/.credentials.json`). This endpoint is undocumented and may change; turn polling off in Settings.
- Codex: `account/rateLimits/read` and `account/rateLimits/updated` from `codex app-server`.

## Data

- Chats run in a shared, hidden folder: `chat/` inside Electron `userData`
- New task folders: `~/Agora/` (configurable)
- Conversation records and event logs: Electron `userData` (`~/Library/Application Support/Agora` on macOS)

## Test

```sh
npm test                 # unit tests: parsers, history, sessions, queue, approvals, usage
npm run test:sdk         # real Agent SDK + bundled Claude Code against a fake Messages API
npx electron test/e2e/run.js --out=/tmp/x   # drives the whole app, saves screenshots
```
