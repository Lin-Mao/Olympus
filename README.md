# Olympus

A local desktop workspace for Claude Code and Codex, built around long-running conversations.

- **Sessions** let you talk to Claude or Codex and ask for changes in the same conversation. Choose a provider, type a message, and send. Projects and working folders are optional. The permission selector starts at **Ask me** unless you change the default in Settings.
- **Copy a code block** with the button that shows at its top right corner while the pointer is on it: in a reply, in Quick Ask, in a session opened from search and in a Markdown document in the preview. It copies the code alone, also while the reply is still being written. Notes have their own Copy on each block.
- **Reply to a passage** by selecting text in a conversation or a document and choosing *Reply*. A box opens beside it with the passage, and from a document its file name. **⌘↵** sends just this reply, or queues it while the session is working. **↵** (or **+**) adds it to the message box as a chip, so you can reply to several passages and send them together. A chip shows the beginning of the passage and then your reply, so that several short replies can be told apart, and with the pointer on it the passage is marked in the conversation. Click a chip to edit or remove its reply. Clicking away or Esc keeps what you wrote as a chip. While choosing characters in an input method, ↵ and Esc go to the input method. Esc with only a selection clears it.
- **Workspaces** put chats and documents in two resizable tab groups. Browse files before sending a message, then work on a draft beside a chat or compare two documents.
- **Document tabs** support HTML, Markdown with LaTeX and Mermaid, PDF, SVG, images, CSV tables and highlighted code. The same viewer opens HTML, SVG and Mermaid blocks from chat. Select supported text and choose *Reply* to reply to it. Versioned session files keep their snapshot menu and PDF export.
- **Attachments** can be dropped into the conversation, pasted, or added with ＋. Click an image thumbnail before sending to zoom in or use the arrow keys to check other images. Esc returns to the draft. Right-click an image to copy it, before or after sending, or press ⌘C while it is open. Pasted text over 2,000 characters or 40 lines is attached as a file. **Insert as text** puts it back in the message. Attachments are kept with the session as read-only copies (`tasks/<id>/uploads/` in Olympus's data folder), never written into the work folder, so a project or repository only ever gets the agent's own changes. The agent is given their full paths and read access. Deleting a session moves its uploads to the Trash.
- **Terminals**: a shell as a tab beside chats and files, in the folder of the tab you are in. Run `claude` or `codex` in it when you want their own interface.
- **Notes** (⌘2): ideas, to-dos and things to come back to, for you. AI sessions read only the notes you link to their project.
- **Live**: every open Claude Code and Codex session on this computer, in Olympus or any terminal: which need you, which are running a tool or waiting on the model, and the last hour as colored blocks.
- **Session cards**: each session keeps a one-line summary of your last request and one of the result, shown in Live and in the sidebar's tooltips.
- **Search**: find what was said in any session from the sidebar, including sessions the CLIs saved on disk (`~/.claude/projects`, `~/.codex/sessions`).
- **Usage** in the status bar shows your Claude and Codex plan limits and when they reset. The stacked icon in a chat header shows cumulative session tokens. Hover or click for uncached input, cached input and output. Sessions without a complete cache breakdown show combined input and output.

Each conversation keeps one agent process for as long as you talk to it. **Send**, **Stop** and **Queue** share one button. While a turn is running, an empty composer shows the stop square. Adding text or an attachment switches it to **Queue**. Enter queues the follow-up and ⌘Enter (Ctrl+Enter on Windows and Linux) steers the current turn. Esc stops work or cancels a queued start without clearing your draft or pending messages. Click a queued message to edit it in the message box. When the agent asks for permission or needs an answer, respond in the conversation. An idle agent is put to sleep after an hour and wakes with the full conversation on your next message.

A command the agent leaves running after its reply is shown as **Running in the background** in the chat header. You can go on talking meanwhile, and the agent reports by itself when it is over. If a message of yours is waiting, the result goes along with it. A report uses some of your plan, like any reply, and nothing goes on once Olympus quits. Stop ends the current turn with its own command and leaves earlier ones running. Archiving the session, switching it to or from read only, or continuing it in a terminal would end them, so Olympus asks first. If Claude Code or Codex has deleted its own record of a conversation, Olympus goes on from the messages it kept and says so.

Sending a message moves it to the top of the conversation and leaves room below for the work. When that no longer fits, the view follows the current step. A reply taller than the screen stops at its start. Scroll up to stop following; the round ↓ button goes back to the end and shows a dot when something new has arrived.

Olympus uses the sign-ins you already have, so it runs on your existing subscriptions. It cannot read chats from the Claude or ChatGPT apps; those live on their servers.

On macOS, click the coffee cup at the lower right to turn on **Keep Awake**. While plugged in, your Mac can lock and turn off the display without going to sleep from inactivity. A pause symbol means you're on battery. Plugging back in resumes Keep Awake unless you turned it off. Closing the window keeps your choice. Quitting Olympus releases it, and the next launch starts with it off. Closing the lid, choosing Sleep or losing your network connection can still interrupt a task.

The macOS Dock badge counts conversations with a reply completed while you were away or a request waiting for you. Each conversation counts once. Returning to the app keeps the count. Open a conversation and view its latest reply to clear that unread item. A question or approval stays counted until resolved. The status bar still shows just the requests waiting for you.

## Projects and sessions

Click the pencil icon in the sidebar’s top bar for a standalone **New session** (⌘N or Ctrl+N), or open a project's page to start there. The lightning bubble opens **Quick Ask**. The sidebar toggle stays at the left edge of the workspace when the sidebar is closed. **Notes**, **Artifacts**, **Live** and **Settings** are at the bottom of the sidebar.

**Search sessions** (⌘K or Ctrl+K) looks in titles, project names and what you and the agents said, not in command output. A result opens the conversation at the first match, with the others in its find bar. The button in the search box adds sessions run outside Olympus, which you can read but not continue here; their header leads to the project they belong to. With no words typed it lists the latest of them. Esc ends the search. Nothing is sent to a model.

**Quick Ask** (⇧⌘N or Ctrl+Shift+N) can search the web and read public pages when needed. Search terms and URLs may reach external services. Minimize the panel to keep working. A green dot means a reply is in progress, blue marks an unread answer, and red indicates an error. The purple background means you can return to the conversation. Closing the panel discards it. Choose **Save as chat** to keep it in Recents.

**+** in the tab bar adds a **New session** (⌘T), a **Terminal** or a **Note**. A terminal starts in the folder of the current tab, for a session in its own worktree that is the worktree. Closing its tab ends it, and asks first while something runs in it. Right-click a chat's tab to **Continue in the command line**: the conversation goes on in Claude Code or Codex itself, and what you say there does not come back to the chat.

The icons at the top right of a session archive it or delete it. **Archive** takes it out of the sidebar, to **Archived** on its project's page, closes its tab and ends its idle agent process. **Undo** appears for a few seconds. Opened again, the session is marked **Archived** beside its title, with **Restore** at the right. Sidebar search finds every archived session, also those without a project. Nothing is deleted, and it returns to the list when you send a message or choose **Restore**. **Delete** removes the conversation and its saved file versions from Olympus for good, and moves attachments to the Trash. Both keep your working files and the transcript the CLI saved.

- Use **+** beside **Projects** to create a project. Its optional folder becomes the default for new sessions and terminals.
- Open **•••** beside a project, or **Options** on its page, and choose **Project color**. Hover or use the arrow keys to preview a color for the current workspace. Click or press Enter to save, Esc to cancel, or choose **Default** to restore the original appearance. The choice stays local and follows the project across sessions and split views.
- Click a project's name to return to where you were in it. **•••** beside the name, or a right-click on the row, opens a menu: start a session, go to the project's page, change its color, take it out of the sidebar, rename it or delete it. Its card in **Projects** also opens the page. The page has a message box for a new session, the project's sessions, and its instructions, knowledge, memory, Artifacts and folder. Click the folder icon beside the name to expand or collapse its session list without leaving what you are reading.
- Click the **Projects** heading to browse, search and sort all projects. A grid icon appears when you hover over the heading or focus it with the keyboard. The sidebar lists pinned projects, including new ones. Drag them by name to change their order. Use the pin on a project's page or card to keep it in the sidebar or take it out.
- New sessions inherit the project's folder. Before sending, click the folder in the message box to choose another one. **×** restores the project folder. To start in a separate folder, choose **Options → Session options → Use a separate folder for this session**. Projects without a default folder use separate folders automatically. Hover over the folder to see the path.
- **Session options** also lets you choose a model, title, additional folders or an isolated Git worktree. Returning to a draft with text or attachments keeps its folder selection. Starting a new session after leaving an empty separate-folder draft restores the project folder.
- After the first message, **Add folder** gives the current session access to an additional folder on its next turn, subject to the selected permissions. The original working folder, attachments and preview files stay in place. Remove an additional folder with **×**. Earlier messages remain in the conversation.
- On a project's page, choose **Add** or **Manage** beside **Instructions** for rules or **Knowledge** for background text and reference files. Expand an item to edit or remove it, or switch it off to keep it for later. **Save** applies changes across both tabs. Only enabled items go into future project context for the selected model. Existing messages stay in the conversation.
- Enabled rules share 8,000 characters. Enabled knowledge, including source names, can use up to 64 KB of UTF-8 text. Import PDF or UTF-8 text files and review the extracted text before saving. PDF import reads selectable text only, without OCR or images. Editing a snapshot leaves the original file alone. Re-importing the same filename updates its snapshot and keeps its switch setting.
- **Options** beside the project title lets you rename or delete the project and change **Session options** for the next session. Terminal processes only inherit the working folder.
- Open **•••** beside a session to rename or pin it. A session stays in the project it was started in, so nothing said there reaches another project. One without a project can be put in a project once. A session knows your personal memories and those of its own project, never another project’s. Terminal entries last until closed. Claude Code and Codex can also record their own history.
- Pinned sessions keep their order. Other conversations are sorted by your last message or the agent’s final reply. A queued message counts once when you send it. Tool calls, progress updates, approvals and status changes leave the order alone.
- **Recents** holds sessions without a project. Sessions of projects that are not pinned also appear there, with the project's name, while they work or wait for you, when you pin them, and for 7 days after their last message. Older ones are on the project's page and in search. Earlier Chat sessions retain **Read only** access. Earlier Agent sessions retain their configured permissions. Deleting a project returns its sessions to Recents and keeps folders, files and Git branches on disk. Project settings and copies of imported text live in `projects.json` inside the app data directory.

### Tabs, files and split view

Every project keeps its own tabs. The three icons on the tab bar show the left group, both groups side by side, or the right group. Filled panes show which groups will be visible. With both groups open, switching layouts preserves the tabs and divider position. With only a chat open, the middle button is off: opening a file shows it beside the chat by itself. While you look at a file, note or terminal in the only group, the button puts it beside its chat. To see two chats side by side, drag one of their tabs into the conversation, or use **Move to other group** in its context menu. Double-click a divider to reset its size. Closing a tab leaves running work and files intact.

- **Files** opens and closes from the upper-right corner. It follows the session folder by default. Use its folder selector to browse the project root or another checkout. Click a file for a temporary preview, double-click to keep it (files opened from a conversation or from **Artifacts** share that one preview tab too; double-click or drag the tab to keep it), or right-click to open beside another document. Drag a file to a chat to attach a read-only copy. Adding project knowledge opens a review step before saving.
- **Changes** lists the session's recorded outputs, progress and attachments. It uses captured file versions, so an unreported write may only appear in Files.
- Local Markdown links in assistant replies open the current file in the session's preview. A link on its own line appears as a card. Relative paths start in the session's working folder. For a file outside that folder, Olympus asks before previewing just that file until the window closes or reloads. A linked HTML page cannot load neighboring files through this permission. Office files require confirmation to open in their default app. Following a link does not add a file to Artifacts or give the agent access.
- **Chat** shows cards for files the assistant marks for delivery and Olympus verifies against the turn's recorded changes. Explanatory diagrams appear in the reply. Intermediate files stay in **Changes**. Right-click a changed file and choose **Show in chat** to add a missed card, or right-click a card and choose **Hide from chat**. The bookmark on a card adds the file to **Artifacts**. Hiding the card leaves the file and bookmark intact. Word, Excel and PowerPoint files open in the system app.
- Mermaid and SVG diagrams in a reply are drawn where they are written. Click one to open it large, or hover for its code. A diagram too tall to read at that size shows its top. Delivered documents that support preview can get a small picture where the answer first mentions them, as can a whole web page written into a reply.
- Each session remembers its own file tabs, selected preview, split ratio, maximized pane and whether **Files** is open. This includes files opened from the tree. The left navigation is shared by the project. Files opened before the first message follow the new session.
- **Pin to workspace** makes a file available in other chats in the project without changing their active preview or opening a closed split. Select the pinned tab to read it there. **Unpin** keeps the original session's tab. Settings → General → Workspace controls automatic previews.
- Use ⌘T for a new chat in the current project, ⌘W to close a tab, ⌘ShiftT to reopen it, ⌘P to find a file, ⌘F to find text in the conversation, ⌘B to toggle the sidebar and ⌘Option1–9 to select tabs. Use Ctrl instead of ⌘ on other platforms.
- At window widths of 1,450 px and above, the project sidebar defaults to 300 px and Files to 250 px. Drag either divider to set a width for that project. Double-click it to restore automatic sizing for that side.
- A gray pencil marks an unsent draft in the sidebar. It hides while you edit that conversation. Drafts never change the order of the list.
- Existing conversations restore unsent text, quotes and attachments after restarting Olympus on this device. Nothing is sent automatically. Clear the text, quotes and attachments to delete the draft. Sending, queuing or steering successfully also clears it. Temporary Quick Ask and new chats awaiting a first message stay in memory until the window closes or reloads.
- Tabs, layout, expanded folders and supported reading positions are saved locally. Native PDF pages and zoom can be kept while switching tabs in the same group, but are not restored on restart.

### Parallel work

Choose **Settings → Sessions → Worktree mode** or override it for one new session in **Session options**. Olympus checks the folder when you send the first message. Returning to an existing conversation keeps its working folder.

- **Auto** (default) uses the original folder. If another session is writing there, a new writer gets a separate Git worktree. Uncommitted edits stay in the original folder, so Olympus offers to queue there instead. Ordinary folders, repositories without commits and shared additional folders use the queue.
- **Queue** keeps writers in the same folder and runs them in turn. Choose this for successive edits to the same document.
- **Always Worktree** creates a worktree for a selected Git folder even when it is free. Supply a new branch name or let Olympus generate one.

**Live → Queued** shows sessions waiting for a shared folder, a worktree operation or a free writer slot. The second line names the blocking session or shows occupied slots and the configured limit. A blue-gray outline marks the current wait, and half-height bars show past waits. Changing the parallel session limit rechecks pending work immediately. A follow-up message waiting behind an active turn leaves that session's Live status unchanged.

Worktrees start at the current commit. By default, Olympus places them under `<repo>-worktrees/` beside the repository. To keep them inside a repository, add `/.local/` to its Git ignore rules and create `.local/worktrees/` at the repository root. Olympus uses that directory when both folders are real directories and Git ignores the worktree location.

The branch button at the top of a worktree session shows what is left to do: **files changed** (not committed), **Ready to merge**, **Conflicts**, **Merged ✓**, or just the icon when nothing changed. Sessions with unmerged work also carry a branch mark in the sidebar. Git reads this on your machine when a turn ends, a session opens or you return to the window.

Click it to **Review changes**: whether it can be merged, and each changed file, which opens to its differences. New, untracked files are listed by name. Confirm a local merge only after reviewing the files. **Commit & merge** includes all listed changes. **Discard** moves the checkout to Trash and keeps the conversation for reference. Unmerged branches are retained. Once everything is merged, **Clean up** does the same to free disk space. Deleting a conversation leaves its worktree on disk.

Read-only sessions can run alongside writers. Scheduling compares real paths across projects in this app instance. A folder counts as busy while a session works in it, in a folder above it or in one inside it. Git worktrees are separate copies, wherever they are kept. Terminals, other programs, ports and databases can still overlap.

### Artifacts

Open **Artifacts** (⌘3 or Ctrl+3) to search saved documents across all projects, including **No project**. Select a file to preview it, browse its saved versions, or return to its source session. The Artifacts tab in the workspace still lists only that project's documents.

In a note, choose **••• → Insert Artifact…**. The picker starts in the linked project when there is one. Switch to **All projects** to choose another document. You can also drag a document into a note or use **Copy Link** and paste it. A link on its own line becomes a compact card. A link within a sentence stays inline.

Type `[[` in a note, or choose **••• → Insert Link…**, to link another note, a session or an artifact. You can also drag a note from the list or a session from the sidebar into a note, or paste a link from **Copy Link** in a note's menu or a chat tab's menu. Right-click a message or a reply for **Copy Link to Message**: the link opens the session at that message. Artifacts are teal, notes amber and sessions purple with their provider's mark, and cards also say which they are. A note on the Notes page opens there, a note in a project opens as a tab. A link keeps only an id, so renaming does not break it, and a session reading the note does not see what it links to.

A table copied from a reply, a web page, Excel or Numbers is pasted as a Markdown table, with its bold, code and links. **⇧⌘V** pastes plain text.

Click a reference to view the latest document beside the note, or over it on narrow screens. The note stores a local Markdown link with the artifact ID. Inserting a reference neither attaches the document to a chat nor grants an agent access to it. Removing the link leaves the artifact and its versions intact. Removing the artifact from the library leaves an unavailable link in the note.

### Notes

**Notes** at the bottom of the sidebar lists all notes and edits them in place. In a project, **+** → **Note** writes one in a tab, beside a chat if you like. Both show the same note. Olympus remembers the project a note was started in and lists it on that project's page. The colored dot and name below the title identify the source project.

In the Notes list, a blue-gray highlight and a short bar mark the current note. Overlapping squares beside the time mark other notes open in Notes tabs. Rows expand to a second line only when they show a group or project.

Click a note to preview it. The Notes page reuses one italic preview tab on the right and hides the tab strip until you keep a note open. Double-click a note or its tab, choose **Keep Open**, or edit the title or text to keep it. Ticking a to-do saves the change and leaves a preview temporary. Drag tabs to reorder them. Kept tabs reopen in that order after a restart. **×** or ⌘W (Ctrl+W on Windows and Linux) closes a tab without deleting the note. Pinning a note to the top of the list works independently.

Use the folder-plus button to create an optional group. Drag a note to a group or use its **•••** menu. Click a group to fold it, drag its heading to reorder it, or use the group menu to rename it, create a note inside it or delete the group. Deleting a group keeps every note. **All groups** lets you filter the list. A new note starts ungrouped unless you create it in a specific group. Pinned notes appear once at the top and show their home group. Unpinning returns them there. Grouping leaves both the source project and the Markdown file in place.

Markdown is drawn as you type: headings, bold, lists, quotes, links (⌘-click to open), code blocks and pasted pictures. `- [ ]` and `* [ ]` make to-dos you can tick. The signs show only where the cursor is, and text you did not touch is saved as it was. A code block gets its end as you type the third backtick, so that what is below does not turn into code meanwhile: the cursor stays for the name of a language and Return goes inside. Typing the end yourself goes over the one that is there, and Backspace on an empty block takes both away. Notes save on their own. A new note you leave empty is not kept, and deleted ones go to the Trash.

Type or paste a Markdown pipe table, or choose **••• → Insert table** in the editor to start with two columns. Click a cell to select its Markdown. **Tab** and **Shift+Tab** move between cells, and **Tab** in the last cell adds a row. Press **Esc** or move the cursor outside the table to see it formatted. Use `:---`, `:---:` or `---:` in the separator row for left, center or right alignment. Write `\|` for a literal pipe.

Each note is a Markdown file named after its title in `~/Olympus/Notes`, with pictures in `assets/`. Change the folder in **Settings → Sessions**. You can edit the files with other programs. If both sides change a note at the same time, the other version is kept next to it.

A session can read the notes linked to its project, and no others. It cannot change any. A note you start in a project is linked to it. Use **•••** → **Link to project…** or **Change project…** to change that, or choose **None, only for you**. Olympus checks the link each time a session reads a note, and the conversation lists the notes it read. Unlinking does not take back what was already read. Pictures are not passed on. Codex sessions started before this feature cannot read linked notes, start a new one.

The notes folder itself is closed to sessions. Codex enforces this for its commands, except with Full access. Claude Code refuses it for its file tools and common commands, but a script it writes could still open a file. Agents you run outside Olympus, or in a terminal, are not limited. Do not keep passwords in notes. If you choose the notes folder as a session's folder, that session can read it.

## Run

```sh
npm install
npm run dev
```

Development requires Node 22.12 or newer. Claude conversations run on the Claude Agent SDK and its bundled Claude Code runtime. Sign in once with `claude` in a terminal. Codex conversations need the `codex` CLI on your PATH (or set its path in Settings) and a `codex login`.

### Preview changes alongside the installed app

`npm run dev` opens **Olympus Dev** from this checkout. Look for **DEV** in the sidebar and **Dev** on the Mac Dock icon. A second launch focuses the existing Dev window. Use ⌘Q in Dev to quit it.

- On macOS, Dev stores settings, projects, conversations and browser data in `~/Library/Application Support/Olympus Dev/`. New sessions default to `~/Olympus Dev/`. Automatic usage checks and session cards start off.
- Renderer CSS updates in place. HTML, JavaScript, preload, preview and asset edits reload the window and can clear temporary input. Changes in `src/main/` restart Dev, stopping any tasks and terminals running in Dev.
- Both apps can access the same CLI accounts, native history and manually selected folders. Avoid resuming the same CLI session or editing the same files in both apps.

`npm start` still runs the checkout with the regular Olympus profile. Quit the installed app before using that command.

## Build for Apple Silicon

On an Apple Silicon Mac with arm64 Node.js and the Xcode Command Line Tools, run `npm ci` and then `npm run dist:mac`. Open `dist/Olympus-<version>-arm64.dmg` and drag Olympus to Applications. The app is ad hoc signed for local use and has no Apple notarization.

To regenerate the Dock icon after changing `assets/olympus.svg`, run `sips -s format png -z 1024 1024 assets/olympus.svg --out assets/olympus.png`. The build creates the multi-resolution macOS icon from this PNG.

The installer window (size, icon positions, background) comes from `assets/dmg/`. After changing `background.svg`, run `npx electron scripts/dmg-background.cjs`; after changing the layout in `scripts/dmg-window.py`, run the command at the top of that file. If an older Olympus disk image is still mounted, eject it first: Finder looks for the background on the volume with the same name.

## How it talks to the agents

| | Claude | Codex |
|---|---|---|
| Channel | Claude Agent SDK `query()` with a streaming input queue | `codex app-server` (JSON-RPC over stdio) |
| Approvals | `canUseTool` callback | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` |
| Questions | `AskUserQuestion`, answered through `updatedInput.answers` | `item/tool/requestUserInput` |
| Stop | `interrupt()` (the session stays) | `turn/interrupt` |

## Permission levels

Change permissions in the message box. A session's permission applies only to that session. To change the default for future sessions, use **Settings → Sessions → Default permissions**. Switching to or from **Read only** resumes the same conversation on the next turn with an updated tool list and sandbox. Finish the current turn before changing read-only access. A session still queued behind another one can change to any level, and starts at once as **Read only**.

**Read only** limits the model's actions. Olympus still saves conversation history and copies attachments you supply. Terminals run independently with their own permissions.

| Level | Claude | Codex |
|---|---|---|
| Read only | File reading, search, web tools and questions | Read-only sandbox |
| Ask me (default) | `default` with approval prompts | `untrusted` approvals, workspace-write sandbox |
| Edits allowed | `acceptEdits`: edits go ahead, commands ask | `on-request`, workspace-write sandbox |
| Auto | `auto` | `on-request` with `auto_review` |
| Full access | `bypassPermissions` | `never`, no sandbox |

## Session cards

Olympus shows a short local title right away. With automatic cards enabled, a small model names the first clear goal. The card keeps up with the latest exchange, while the title stays stable through design, implementation and testing. A different goal normally needs two substantive turns to change the title. Explicitly moving on to a different task can change it immediately. Short acknowledgments, repeated card refreshes and follow-ups in the same turn do not count as extra turns.

Sidebar search includes the last three automatic titles. Renaming a session yourself clears those aliases and locks the title. Changing only its pin or project keeps the existing naming policy.

When a turn ends, the same small model rewrites the session's card: Haiku for Claude sessions, a small GPT model from Codex's catalog for Codex sessions. It reads an excerpt (the first and latest messages, the last reply, the task list and the names of changed files), which goes only to the provider the session already uses. The call has no tools and is not saved to the CLI's history. It uses a little of your plan; turn it off in **Settings → Sessions → Session activity** to manage summaries manually. Open **•••** beside a session in the sidebar or right-click its chat tab, then choose **Summarize session** or **Update summary**. After an error Olympus waits 10 minutes before trying that provider again. Sessions started outside Olympus have no card yet.

## Profile

Open **Settings → Profile** to see activity from Olympus conversations on this computer. Click your display name to edit it locally. The five figures at the top cover all recorded days. The chart shows the past year, with today as the last square; pick a calendar year beside its title. Select a day, week or cumulative point to inspect the token breakdown and Insights. **Exact** shows full counts. Expand a ranking to compare runs and runtime. Parallel runs each contribute their own duration.

Olympus uses its existing conversation events. It skips imported transcripts and does not scan external CLI history for Profile. Older runs may have incomplete counts or missing settings. Unclassified input has no reliable cache split. A steering message can add usage to the same run.

## Memory

**Settings → Memory** manages personal preferences and separate project collections on this computer. A project keeps its memories across folder renames, conversations and worktrees. Choose **Project knowledge** to edit the project's instructions, notes and imported sources.

When a chat suggests something to remember, a tab above its message box says so. **Review** opens it in a dialog over the chat, where you can change the text and choose **Save**, **Dismiss** or **Later**. A dismissed suggestion is not made again. Later leaves it waiting. The badge on **Memory** counts suggestions across all projects and Personal. In **All**, choose a suggestion under **Needs review** to inspect its source, edit it, accept it or dismiss it. Click **Needs review** to review several together within the current scope. **Review log** shows past decisions. Drag the divider to resize the list, or double-click to return to 30%.

- Use **Add memory**, or select a passage in chat and click the book beside **Reply**. Choose the scope and which providers may receive it. Personal entries can be used across projects. Each project can opt out of personal preferences.
- In a writable project chat, a single-line message starting with `Remember:` or `记住：` requests a project memory. Use `/remember personal …` for a preference across projects. These requests save on successful completion and default to the current provider. Other suggestions wait for review. Model suggestions are optional and may not appear on every turn.
- **Core** prioritizes the full entry at session start. **On demand** sends a short title and retrieves details by topic when relevant. Keep private information out of titles too. For a title without a body, the agent can request details by ID using a read-only tool, up to five additional entries per turn. Olympus checks access and the indexed revision again before returning any text.
- The book in the composer previews what the provider may receive. **Include** attaches a specific entry. **Exclude** blocks new access to that entry for this turn, including subsequent steering messages. Last delivery marks details requested by the agent. Counts are estimates. Earlier messages may still contain text the model has already seen.
- **Organize** checks for similar entries locally by default. The settings button also offers model-assisted review and optional idle checks. Model review sends selected, permitted entries to the configured provider and uses plan allowance. Only accepted changes take effect. Review the differences before merging. You can archive, restore older versions, undo the last change, or permanently remove an entry.
- Markdown export includes active headings and text. Import creates suggestions for review. Local working files live under `memory/USER.md` and `memory/projects/<id>/MEMORY.md` in Olympus app data. They include private metadata, previous versions and pending suggestions. Keep these files private and use Export for sharing.

Olympus starts managed chats with native automatic memory disabled. **Memory settings → Managed chats → CLI defaults** restores provider behavior for subsequent turns. External terminal settings and native files are unchanged. Deleting or excluding memories prevents future attachment but cannot remove information from past requests, existing conversation context or exports. Start a fresh chat for a clean context. Never save credentials.

Codex threads created without the memory tool may need a new conversation for agent-initiated lookup. Automatic matching and explicit selection remain available. Run `node test/e2e/memory-lookup.js` with Codex installed to exercise the real clients against local simulated model responses using temporary homes.

## Usage readings

Open the usage bar and click **Refresh** to check both accounts before sending a message. Each provider allows one manual check per minute in Olympus. The button shows a countdown when neither can refresh, or names the available provider when only one can. Errors and empty replies leave the last reading and its timestamp intact. A limit missing from the latest update shows when it was last read.

Conversations report usage as they go, though not always every limit, so Olympus also checks the accounts that are in use: at most every 10 minutes while a session works (in Olympus or any terminal Live can see), every 5 minutes once a limit is 80% used, and when you open the usage panel and the last check is over 5 minutes old. Nothing is checked while all sessions are idle or the window is closed. Change the interval in Settings, or set it to 0 for manual checks only.

After "too many requests" Olympus waits as long as the service asks (5 minutes at the least), or 15 minutes doubling up to 2 hours, then checks at most once an hour for a day. Other failures wait 5 minutes, doubling up to an hour, and **Refresh** can retry sooner.

- Claude reports limits during conversations. Direct checks use `GET api.anthropic.com/api/oauth/usage` with Claude Code's saved sign-in (macOS Keychain item `Claude Code-credentials`, else `~/.claude/.credentials.json`). This endpoint is undocumented and may change. Disabling Claude account checks in Settings also disables manual checks for Claude.
- Codex supplies `account/rateLimits/read` and `account/rateLimits/updated` through `codex app-server`.

## Data

- Profile saves local daily summaries and replay positions in `activity/today.json` under Electron `userData`. Past days are grouped by year in `activity/YYYY.json`. Deleting a session keeps its aggregate activity. The annual summaries contain counts, durations, provider, model, effort and speed, without conversation text or task IDs.
- Each conversation works in its own folder in `~/Olympus/` (configurable), or in the folder selected for the session. Olympus removes an automatically created folder if it is still empty when the session goes to sleep.
- New automatic folders use a UTC date, two to five English keywords and four characters from the session ID, for example `2026-12-14-paper-analysis-a3f2`. The session title is separate and stays in the language of your message. Short English topics are processed locally. When needed, Macs with Swift and an available on-device Apple language model can translate or summarize the title or first line. Naming makes no extra Claude or Codex request. If no suitable label is available, Olympus uses `session`. Renaming or resuming a session keeps its original path.
- File versions for the preview: `tasks/<id>/versions/`, and attached files: `tasks/<id>/uploads/` (read-only), both inside Electron `userData`
- Conversation records and event logs: Electron `userData` (`~/Library/Application Support/Olympus` on macOS)
- Settings, projects, the list of notes and Artifacts keep their last good copy as `<file>.bak`. A damaged file is restored from it at the next start, and kept as `<file>.damaged-<time>`.
- File versions take up to 500 MB per session. Beyond that the oldest go first, never the latest of a file.
- Each existing conversation with unsent input keeps one local `userData/drafts/<id>.json`. Pasted images are stored separately until removed or sent. Files on disk are referenced by path and checked for changes before sending. Deleting the draft leaves the original files intact.

## Test

```sh
npm test                 # unit tests: parsers, history, sessions, queue, approvals, usage
OLYMPUS_BACKGROUND=1 npx electron test/e2e/profile.js  # local activity, settings, single instance
node test/e2e/drafts.js  # quit and relaunch in the background with a temporary profile
npx electron test/e2e/dev.js  # Dev data isolation and live updates in a temporary profile
npm run test:sdk         # real Agent SDK + bundled Claude Code against a fake Messages API
npx electron test/e2e/thumbs.js --out=/tmp/t   # small pictures of files in replies, drawn in isolation
npx electron test/e2e/diagrams.js --out=/tmp/d   # diagrams in replies: drawing, code, themes, reading position
npx electron test/e2e/find.js --out=/tmp/f   # ⌘F in a conversation: folded replies, live updates, split view
npx electron test/e2e/follow.js --out=/tmp/w   # where a conversation scrolls as you send, read and get answers
npx electron test/e2e/run.js --out=/tmp/x   # drives the whole app, saves screenshots
node test/e2e/notes-access.js               # what Claude Code and Codex can read of your notes, offline
npx electron test/e2e/long-run.js           # what must not grow while Olympus stays open: conversations in memory, page nodes and listeners, terminals
OLYMPUS_BACKGROUND=1 npx electron test/e2e/artifact-links.js  # global library, references, version history and unlinking
npx electron test/e2e/notes.js --out=/tmp/n  # notes on their page and as tabs, the menu of the plus, terminals as tabs
npx electron test/e2e/workspace.js --out=/tmp/workspace  # tabs, file tree, pinning and session switching
npx electron test/e2e/window.js  # closing, crashing and reopening the window while sessions and terminals go on, and quitting
npx electron test/e2e/titles.js  # scripted topic changes, visible titles and alias search
node test/e2e/codex-background.js  # background commands and their reports, real Codex against local simulated replies
npx electron test/e2e/stable.js --out=/tmp/s   # your text, caret and selection while a turn ends, formulas, memory use, long text
npx electron test/e2e/preview.js --out=/tmp/y  # conversations, preview pane, versions, attachments, isolation
```

Any run from source, including `npm start`, opens its window behind the others without activating, so it never takes the keyboard from the app you are working in. Click the Dock icon to bring it forward. The end-to-end tests also set `OLYMPUS_BACKGROUND=1`, which hides the Dock icon. New e2e entry points should set it too.

## Preview security

Previews run in a sandboxed frame on the `olympus-preview://` protocol, with separate origins for sessions and project folders. A project preview can read resources inside that project folder. A session preview uses its own working directory and attachments. Pages may load scripts, styles and fonts from a few public CDNs (jsDelivr, cdnjs, unpkg, esm.sh), but `fetch`/XHR only reach their own folder, images and frames stay local, and links open in your browser. Markdown, CSV, code and diagrams render with bundled libraries (marked, KaTeX, highlight.js, Mermaid) and need no network.
