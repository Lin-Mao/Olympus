# Agora

A local desktop workspace for Claude Code and Codex, built around long-running conversations.

- **Conversations**: one place for Claude and Codex. Each conversation switches between two modes from the message box:
  - **Chat**: read-only. The agent answers, searches the web and reads files you attach; nothing on your computer changes.
  - **Cowork**: the agent works in the conversation's folder, makes and edits files, and runs what the permission level allows.
- **Preview pane**: what the agent makes opens next to the conversation, like Claude's artifacts: HTML pages (scripts run), Markdown with LaTeX math and Mermaid diagrams, PDF, SVG, images, CSV tables and highlighted code. Every change is kept as a version you can step back through. Select text in a preview and choose *Ask about this* to quote it into your next message; export any preview as PDF. HTML, SVG and Mermaid blocks in a chat reply open there too.
- **Attachments**: drop files on the conversation, paste screenshots, or use ＋. They are copied into the conversation's `attachments/` folder and the agent reads them with its own tools.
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

- Each conversation works in its own folder in `~/Agora/` (configurable), or in a folder you pick when you start it in Cowork. A folder that is still empty when the agent goes to sleep (a plain chat) is removed.
- File versions for the preview: `tasks/<id>/versions/` inside Electron `userData`
- Conversation records and event logs: Electron `userData` (`~/Library/Application Support/Agora` on macOS)

## Test

```sh
npm test                 # unit tests: parsers, history, sessions, queue, approvals, usage
npm run test:sdk         # real Agent SDK + bundled Claude Code against a fake Messages API
npx electron test/e2e/run.js --out=/tmp/x   # drives the whole app, saves screenshots
npx electron test/e2e/preview.js --out=/tmp/y  # conversations, preview pane, versions, attachments, isolation
```

## Preview security

Previews run in a sandboxed frame on the `agora-preview://` protocol, one origin per conversation, so a page made in one conversation cannot read another's files. Pages may load scripts, styles and fonts from a few public CDNs (jsDelivr, cdnjs, unpkg, esm.sh), but `fetch`/XHR only reach their own folder, images and frames stay local, and links open in your browser. Markdown, CSV, code and diagrams render with bundled libraries (marked, KaTeX, highlight.js, Mermaid) and need no network.
