// One prompt for all sessions. Permissions determine which tools can act.
const LEVELS = ['read', 'ask', 'edits', 'auto', 'full'];
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'AskUserQuestion'];
const SESSION_PROMPT = [
  'You are in a conversation in Olympus. Follow the user’s request on each turn.',
  'Answer questions, translate and discuss plans directly in the conversation. Use Markdown and LaTeX when helpful.',
  'Search the web when a question needs current information. Files the user attaches are read-only copies; the message lists their full paths.',
  'Run commands or change files only when needed for the work the user requests. Ask when a decision is needed.',
  'When asked to create a file or implement a change, work in the selected folders and summarize what changed.',
  'Olympus previews HTML, Markdown, SVG, PDF, images, CSV and code files. Inline visuals can use fenced html, svg or mermaid blocks.',
  'For a visual deliverable prefer self-contained HTML. Previews can load scripts and styles from cdn.jsdelivr.net, cdnjs.cloudflare.com, unpkg.com or esm.sh.',
].join(' ');

// Claude Code knows this by itself. Codex would wait for the command, or never mention it again.
const BACKGROUND_PROMPT = 'When the user asks to run something in the background, start the command, leave it running in its session and end your turn with a short note. '
  + 'Do not wait or poll for it, and do not detach it with & or nohup. Olympus sends you the result when it finishes, also after your turn.';

const PROFILES = { read: 'olympus_read', write: 'olympus_write' };   // Codex permission profiles

function normalizeLevel(level, fallback = 'ask') {
  return LEVELS.includes(level) ? level : fallback;
}

function instructions(task) {
  const parts = [SESSION_PROMPT, `Working folder: ${task.cwd}`];
  if (task.addDirs?.length) parts.push('Additional folders selected by the user: ' + JSON.stringify(task.addDirs));
  if (task.projectContext) parts.push(task.projectContext);
  if (task.memoryInstructions) parts.push(task.memoryInstructions);
  if (task.shelfContext) parts.push(task.shelfContext);
  if (task.autonomy === 'read') parts.push('Read-only permission is active. Do not change files. Explain proposed changes in your reply.');
  return parts.join('\n\n');
}

function claudeOptions(task) {
  const level = normalizeLevel(task.autonomy);
  return {
    permissionMode: { read: 'default', ask: 'default', edits: 'acceptEdits', auto: 'auto', full: 'bypassPermissions' }[level],
    tools: level === 'read' ? READ_TOOLS : undefined,
    append: instructions(task),
    // The session's uploads folder sits outside the work folder; reading it must not need approval.
    additionalDirectories: [...(task.addDirs || []), ...(task.uploadsDir ? [task.uploadsDir] : [])],
  };
}

// Nobody reads the notes folder directly, only linked notes through the tool. These rules hold for
// Claude's file tools and the shell commands it knows, such as cat. A script can still open a file.
function claudeDeny(task) {
  const pattern = (p) => '/' + p.replace(/[\\*?[\]{}!#]/g, '\\$&');
  return (task.closedPaths || []).flatMap((p) => [`Read(${pattern(p)})`, `Edit(${pattern(p)})`]);
}

// The same as the two sandboxes below, without the closed paths. Codex enforces this for every command in its sandbox.
function codexProfiles(task) {
  if (!task.closedPaths?.length) return [];
  // With one of these in it, Codex reads a path as a pattern, which does not cover what is inside a folder.
  const paths = task.closedPaths.flatMap((p) => {
    const exact = p.replace(/[[*?{]/g, '[$&]');
    return exact === p ? [p] : [exact, `${exact}/**`];
  });
  const closed = `{${paths.map((p) => `${JSON.stringify(p)}="deny"`).join(',')}}`;
  return [
    `default_permissions="${PROFILES.read}"`,
    `permissions.${PROFILES.read}={extends=":read-only",filesystem=${closed},network={enabled=true}}`,
    `permissions.${PROFILES.write}={extends=":workspace",filesystem=${closed}}`,
  ].flatMap((c) => ['-c', c]);
}

function claudePermissionMode(task) { return claudeOptions(task).permissionMode; }

// Codex app-server thread and turn settings.
function codexPolicy(task) {
  const level = normalizeLevel(task.autonomy);
  const write = { type: 'workspaceWrite', writableRoots: task.addDirs || [], networkAccess: false };
  const base = {
    developerInstructions: level === 'read' ? instructions(task) : `${instructions(task)}\n\n${BACKGROUND_PROMPT}`,
    profile: level === 'full' ? null : PROFILES[level === 'read' ? 'read' : 'write'],   // in place of the sandbox, see codexProfiles
  };
  switch (level) {
    case 'read': return { ...base, approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: true }, approvalsReviewer: 'user' };
    case 'full': return { ...base, approvalPolicy: 'never', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' }, approvalsReviewer: 'user' };
    case 'auto': return { ...base, approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: write, approvalsReviewer: 'auto_review' };
    case 'edits': return { ...base, approvalPolicy: 'on-request', sandbox: 'workspace-write', sandboxPolicy: write, approvalsReviewer: 'user' };
    default: return { ...base, approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: write, approvalsReviewer: 'user' };
  }
}

module.exports = { normalizeLevel, claudeOptions, claudePermissionMode, claudeDeny, codexPolicy, codexProfiles, PROFILES };
