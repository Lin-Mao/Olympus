// What each permission level and mode means for each CLI.
//
// Levels (tasks):  ask   - every action that needs permission waits for your approval
//                  edits - file edits run on their own; commands still ask
//                  auto  - the agent's own safety review decides
//                  full  - no checks, no sandbox
// Chats are plain conversations: read-only, web search allowed, nothing to approve.

const LEVELS = ['ask', 'edits', 'auto', 'full'];

const COWORK_PROMPT = (cwd) => [
  `You are working on a task in the folder ${cwd}, in a long-running conversation with the user.`,
  'Save every deliverable (documents, data, code, figures) as files in that folder, using clear file names.',
  'When you finish a piece of work, reply with a short summary and the list of files you produced or changed.',
  'If you need a decision from the user, ask with the AskUserQuestion tool instead of guessing.',
  'Agora shows the files you write in a live preview pane next to the chat: HTML, Markdown (with $LaTeX$ math and Mermaid),',
  'SVG, PDF, images and CSV. For a visual deliverable (report, dashboard, chart, slides), prefer one self-contained HTML file.',
  'In the preview, scripts and styles load only from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com or esm.sh, and nothing else can reach the network.',
  'Files the user attaches are saved in the attachments/ folder.',
].join(' ');

const CHAT_PROMPT = [
  'You are chatting with the user in Agora, a desktop chat app. This is a conversation, not a coding task.',
  'Answer directly and conversationally, using Markdown (with $LaTeX$ math) when it helps.',
  'Do not create or edit files in this mode. Search the web when the question needs current information.',
  'When a visual would help (a small web page, chart, diagram or styled document), put it in one fenced',
  '```html, ```svg or ```mermaid block: Agora shows it as a live preview next to the chat.',
  'Files the user attaches are saved in the attachments/ folder of the current directory; read them with your tools.',
].join(' ');

const CLAUDE_CHAT_TOOLS = ['WebSearch', 'WebFetch'];
const CLAUDE_CHAT_BLOCKED = ['Bash', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'Task'];

function normalizeLevel(level, fallback = 'ask') {
  return LEVELS.includes(level) ? level : fallback;
}

function instructions(task) {
  const base = task.mode === 'chat' ? CHAT_PROMPT : COWORK_PROMPT(task.cwd);
  return task.projectContext ? base + '\n\n' + task.projectContext : base;
}

function claudeOptions(task) {
  if (task.mode === 'chat') {
    return {
      permissionMode: 'default',
      allowedTools: [],
      autoAllow: CLAUDE_CHAT_TOOLS,   // approved in canUseTool, so nothing bypasses the callback
      disallowedTools: CLAUDE_CHAT_BLOCKED,
      append: instructions(task),
      additionalDirectories: [],
    };
  }
  const level = normalizeLevel(task.autonomy);
  return {
    permissionMode: { ask: 'default', edits: 'acceptEdits', auto: 'auto', full: 'bypassPermissions' }[level],
    allowedTools: [],
    autoAllow: [],
    disallowedTools: [],
    append: instructions(task),
    additionalDirectories: task.addDirs || [],
  };
}

function claudePermissionMode(task) { return claudeOptions(task).permissionMode; }

// Codex app-server thread and turn settings.
function codexPolicy(task) {
  if (task.mode === 'chat') {
    return { approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: true }, approvalsReviewer: 'user', developerInstructions: instructions(task) };
  }
  const level = normalizeLevel(task.autonomy);
  const write = { type: 'workspaceWrite', writableRoots: task.addDirs || [], networkAccess: false };
  const base = { developerInstructions: instructions(task) };
  switch (level) {
    case 'full': return { ...base, approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' }, approvalsReviewer: 'user' };
    case 'auto': return { ...base, approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: write, approvalsReviewer: 'auto_review' };
    case 'edits': return { ...base, approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: write, approvalsReviewer: 'user' };
    default: return { ...base, approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: write, approvalsReviewer: 'user' };
  }
}

module.exports = { normalizeLevel, claudeOptions, claudePermissionMode, codexPolicy };
