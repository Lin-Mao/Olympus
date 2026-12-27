<p align="center"><img src="assets/olympus.svg" width="128" height="128" alt="Olympus icon"></p>

<h1 align="center">Olympus</h1>

Olympus is a desktop app for running Claude Code and Codex. It is a personal open-source project for research and coding work that runs over days or weeks. The name comes from the home of the Greek gods, because the app gathers capable agents and their tools in one place.

Its main features are a workspace per session, one memory shared by both agents, a Live view of all open sessions, and notes. It uses the existing Claude Code and Codex logins and stores its data in local files.

![The Olympus window with projects and sessions, a conversation with Claude, and the web page it wrote](site/images/window.webp)

## Pain points and solutions

| Pain points of existing tools | Solution in Olympus |
|---|---|
| Several agents run in different apps and terminals, and it is hard to see which one is waiting for input. | **Claude Code and Codex in one app, with a Live view.** It lists every open session on the computer, its current activity, and whether it is waiting for input. |
| Each agent keeps its own memory, which is hard to inspect and not shared with the other agent. | **One shared memory with two levels.** Personal entries apply globally, project entries in one project. Agents can suggest entries, which take effect only after review. |
| Switching between tasks means finding the right files and windows again. | **A workspace per session.** Open files, the split and scroll positions are restored on every switch. Project colors make different projects easier to tell apart. |
| Two agents working in the same folder can overwrite each other's files. | **Folder locks and Git worktrees.** A second session either waits for the folder or gets its own worktree. Changes are reviewed and merged in the same window. |
| Findings get buried in long conversations. | **Notes next to the chat.** A note can hold cards that link to sessions, artifacts and other notes, so a finding can be traced back to its source. |
| The topic of a session changes over time, and its title no longer matches. | **Titles that follow the topic.** The title is updated when the goal of the session changes, but not for a side question. A one-line summary shows the latest result. |
| After an agent is stopped, the queued messages still belong to the old plan. | **Stop holds the queue.** The next message goes first. Older queued messages wait until they are sent explicitly. |
| A long answer often needs several replies, each to a different passage. | **Inline replies.** Selecting text opens a reply box. Replies can be collected and sent together, each with the passage it quotes. |

## Features

- **Session workspaces.** Chats, documents, notes and terminals are tabs, and any two can be shown side by side. Supported files are web pages, Markdown with LaTeX and Mermaid, PDF, SVG, images, CSV tables and code.
- **Memory.** Each entry can be shared with Claude, Codex or both. Entries link to the message they came from and have a version history.
- **Live view.** Shows the state of each session, the current command, and a timeline of the last hour. Sessions in other terminals are included.
- **Notes.** Plain Markdown files. An agent can read only the notes linked to its project and cannot edit them.
- **Projects.** Combine sessions, a folder, instructions, reference files, notes and memory.
- **Conversations.** Messages can be queued for the next turn or steer the running one. Approvals and questions appear directly in the conversation.
- **Git worktrees.** Changes are reviewed file by file, and conflicts are detected before the merge.
- **Permissions.** Five levels per session, from read-only to full access, for both agents.
- **More.** Search across sessions, temporary chats with web search, artifacts with version history, plan usage, an activity overview of the past year, notifications and Keep Awake.

![The Live view, with sessions grouped by state and a timeline of the last hour](site/images/live.webp)

## Build from source

The current version is 0.3.0. There is no prebuilt download.

Requirements:

- Node.js 22.12 or newer
- a Claude or ChatGPT plan that includes Claude Code or Codex

Sign in to Claude Code, Codex or both:

```sh
claude
codex login
```

Install the dependencies and start the app:

```sh
git clone https://github.com/Lin-Mao/Olympus.git
cd Olympus
npm ci
npm start
```

### Packaging

Olympus is built with Electron. So far it has been tested only on macOS. Windows and Linux are untested and need some changes, for example in finding the `codex` command, the default shell, and the Live view of sessions in other terminals.

The packaging script supports Macs with Apple silicon and needs the Xcode Command Line Tools:

```sh
npm run dist:mac
```

It creates a disk image in `dist`. The app is signed for local use and not notarized by Apple.

## Development

```sh
npm ci
npm run dev   # opens Olympus Dev, with its own settings and data
npm test      # unit tests
```

Olympus Dev can run next to the installed app. Changes to the source reload the window or restart it.

## Data

Olympus has no server and no account. Messages are sent to Anthropic or OpenAI through Claude Code or Codex, as in a terminal.

| Data | Location |
|---|---|
| Conversations, memory, file versions and settings | `Olympus` folder in the application data directory of the system |
| Notes | `~/Olympus/Notes` |
| Working folders of sessions without a chosen folder | `~/Olympus` |

The last two locations can be changed in Settings.

## Documentation

The `site` folder contains two self-contained HTML pages, which can be opened in a browser after cloning:

- `site/index.html` introduces Olympus with screenshots.
- `site/design.html` describes how each part works and the reasons behind the design.

Screenshots show version 0.3.0 with sample data.
