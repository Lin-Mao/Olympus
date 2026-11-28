# Agora

A local desktop workspace for Claude Code and Codex, built around long-running conversations.

- **Chat**: talk to Claude or Codex, no folder needed. Read-only; the agent can search the web but cannot edit files or run commands.
- **Tasks**: give an agent a goal and a folder. It works there, shows each step, tracks its to-do list, and lists the files it produced.
- **Terminals**: interactive Claude Code, Codex, or shell sessions side by side.
- **History**: browse and search sessions the CLIs saved on disk (`~/.claude/projects`, `~/.codex/sessions`), resume one in a terminal, or continue it in Agora.
- **Usage**: the status bar shows how much of your Claude and Codex plan limits you have used, and when each window resets.

Every chat and task keeps one agent process for as long as you talk to it. Messages you send while it is working wait in a queue and go out when the turn ends. When the agent wants to run a command, change a file, or ask you something, a card appears in the conversation and it waits for your answer. An idle agent is put to sleep after 30 minutes and wakes with the full conversation on your next message.

Agora uses the sign-ins you already have, so it runs on your existing subscriptions. It cannot read chats from the Claude or ChatGPT apps; those live on their servers.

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
