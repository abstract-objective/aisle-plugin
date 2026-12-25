// How AIsle's keep rule finds a chat's known goal (D126 (1), job kg9). The design is
// research/d126-keep-going/design.md 3a and 3d case 3; the facts are kg1-facts.md 4, 6 and 8; the plan and its choices
// are research/d126-keep-going/kg9-plan.md. The keep rule itself is the gate section 10 (keepStop, job kg2), whose
// `goal` input this file makes: { kind: 'job' | 'typed' | 'queue', id, role: 'worker' | 'brain', expected?, standAside?,
// forged? }, or null.
//
// A goal is found only from what D126 names, from local files and the plugin's own records, never by asking:
//   1. .aisle-job at the project root (tools/job.mjs take);
//   2. a `Claim: <job> ...` this chat posted: its own post_message call in transcript_path, confirmed by the room's
//      answer "Posted as #";
//   3. an open plan job whose agent field names this chat: its chat id (chat-mark-rules.mjs), its session id, or the
//      branch its worktree is on;
//   4. a `Goal:` line in a prompt the person typed, typed as the transcript shows it (kg1 fact 4);
//   5. a queue or a job kept by tools/job.mjs keep / keep --worker, in the signed goal store in the plugin's data
//      folder (kg3's proof-format.md section 5); a record whose signature fails is held as edited, never read as none.
// And only while the plugin's own data folder says `keep: on` (design 3a: on by default in Ofir's projects, by his
// words of 2026-10-27). It stands aside while the built-in /goal holds the session, so a chat never has two holders. A
// chat with none of these, or with keep off, has no goal and is never held.
//
// It also makes the record of the person's [your user] limit by kg1 fact 8's route: from a read_chat answer, the newest
// line the room marks [your user] that is not an assistant's, kept as { seq, limit, at, session } and signed, never its
// text (roomLimitRecord).
//
// Nothing here reads a file itself: every read goes through `io.text(path)`, which the caller gives (node:fs in a command
// hook or a test, or ioFromHooks($) in the hooks module). It writes nothing, runs nothing, asks nothing and reaches no
// network. It never reads a path under ~/.claude/settings*, and never takes the switch or the store from a data folder
// inside the project. It imports only its sibling rules files, as the other hook modules do; not the gate (the plugin
// keeps the gate unnamed until it goes live, its gate test's "inert" check), so what it needs from the gate and engine/ is
// copied below and test/keep-goal.test.mjs pins each copy to its source. Signatures use the environment's own Web
// Crypto (crypto.subtle), as chat-mark-rules.mjs's chatIdOf does.
//
// Wired by job kg4: keep-hook.mjs, the Stop, UserPromptSubmit and read_chat command hooks in hooks.json, calls findGoal and
// roomLimitRecord (kg9-plan.md, "How kg4 switches it on"). The hooks module still never loads this file: index.mjs names it
// (KEEP_MODULE) without loading it, so a broken keep.mjs can never stop the self-update loading.
import { chatIdOf, sessionText } from './chat-mark-rules.mjs';

/** The plugin data's own folder for D126 (tools/oversee.mjs KEEP_DIR). */
export const KEEP_DIR = '.aisle-keep';
/** `<data>/.aisle-keep/settings.txt`: a line `keep: on` turns the rule on for this computer (design 3a). */
export const SETTINGS_FILE = 'settings.txt';
/** The goal store, `<data>/.aisle-keep/goals/<session>.json` (tools/job.mjs goalPath). */
export const GOALS_DIR = 'goals';
/** The job file a worktree holds (the gate JOB_FILE, chain.mjs JOB_FILE). */
export const JOB_FILE = '.aisle-job';
/** The plan, from the project root. */
export const PLAN_FILE = 'aisle/PLAN.md';
/** What /goal's own argument says to end it with (docs-facts.md, goal.md). */
export const GOAL_CLEAR_WORDS = Object.freeze(['clear', 'stop', 'off', 'reset', 'none', 'cancel']);
/** True since job kg4 wired the rule: keep-hook.mjs, run by hooks.json's command hooks, calls findGoal on a real chat. */
export const KEEP_WIRED = true;

// ---- 1. Copies, each pinned to its source by test/keep-goal.test.mjs ----------------------------------------------------

/** the gate LIMIT_PHRASES (design 3d case 3, kg2-notes 6). */
export const LIMIT_PHRASES = Object.freeze(['stop', 'pause', 'hold on', 'wait', 'only part', 'and stop', 'until i say', 'don\'t continue', 'do not continue', 'dont continue', 'that\'s all', 'that is all', 'thats all']);
const NEGATIONS = new Set(['don\'t', 'dont', 'do not', 'never', 'no', 'not', 'without', 'can\'t', 'cannot', 'won\'t']);
/** the gate holdsLimit: whether text sets a limit, one of LIMIT_PHRASES as whole words, not right after a negation. */
export function holdsLimit(text) {
  const s = ` ${String(text ?? '').toLowerCase().replace(/[’‘]/g, '\'').replace(/\s+/g, ' ').trim()} `;
  for (const phrase of LIMIT_PHRASES) {
    const re = new RegExp(`(?<=[^a-z'])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^a-z'])`, 'g');
    for (const m of s.matchAll(re)) {
      const before = s.slice(0, m.index).trim().split(' ');
      const last = before.at(-1)?.replace(/[^a-z']/g, '') ?? '';
      const two = before.slice(-2).join(' ').replace(/[^a-z' ]/g, '');
      if (NEGATIONS.has(last) || NEGATIONS.has(two)) continue;
      return true;
    }
  }
  return false;
}

/** the gate readJsonl: a transcript (JSONL text or its parsed lines) → the lines, skipping any that do not parse. */
export function readJsonl(text) {
  if (Array.isArray(text)) return text;
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* a torn last line */ } }
  return out;
}

/** chain.mjs readJobFile, the id only: the `job:` field of .aisle-job's head, or ''. */
export function jobFileId(text) {
  for (const l of String(text ?? '').split(/\r?\n/)) {
    if (!l.trim()) break;
    if (l.trim().startsWith('#')) continue;
    const m = /^([a-z][a-z -]*):\s?(.*)$/i.exec(l.trim());
    if (m && m[1].toLowerCase() === 'job') return m[2].trim();
  }
  return '';
}

// engine/aisle/plan.mjs readChecks, as it reads a checks field (cutChecks, readCheck, repoPath, isRepoPath).
const OPEN_QUOTES = '"“', CLOSE_QUOTES = '"”';
const goodPath = (p) => !/^(\/|[A-Za-z]:|~)/.test(p) && !p.split('/').includes('..') && !p.includes('\\');
const isLoopPath = (p) => Boolean(p) && !/[\s:$%]/.test(p) && p[0] !== '-' && goodPath(p)
  && p.replace(/\/$/, '').split('/').every((s) => s && s !== '.' && s.toLowerCase() !== '.git');
const isRepoPath = (p) => isLoopPath(p) && !/[*?[\]{}]/.test(p);
const repoPath = (p) => String(p ?? '').trim().replace(/^\.\//, '');
function cutChecks(s) {
  const out = [];
  let from = 0, open = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (open) { if (CLOSE_QUOTES.includes(c)) open = false; } else if (OPEN_QUOTES.includes(c)) open = true;
    else if (c === ';') { out.push(s.slice(from, i).trim()); from = i + 1; }
  }
  out.push(s.slice(from).trim());
  return out;
}
function quotedHead(s) {
  if (!OPEN_QUOTES.includes(s[0])) return null;
  for (let i = s.length - 1; i > 0; i--) if (CLOSE_QUOTES.includes(s[i])) return { text: s.slice(1, i).trim(), after: s.slice(i + 1) };
  return null;
}
function readCheck(item) {
  const t = String(item ?? '').trim();
  const head = /^(test|commit|live|file|grep!?|judge)(?=[\s"“]|$)/i.exec(t);
  if (!head) return null;
  const kind = head[1].toLowerCase();
  const rest = t.slice(head[0].length).trim();
  if (kind === 'commit' || kind === 'live') return rest ? null : { kind };
  if (kind === 'test' || kind === 'file') { const path = repoPath(rest); return isRepoPath(path) ? { kind, path } : null; }
  const q = quotedHead(rest);
  if (!q || !q.text) return null;
  if (kind === 'judge') return q.after.trim() ? null : { kind, text: q.text };
  const path = repoPath(q.after);
  return /^\s/.test(q.after) && isRepoPath(path) ? { kind, text: q.text, path } : null;
}
/** A checks field → the checks plan.mjs reads from it (the bad items dropped), each said once. */
export function readChecks(text) {
  const checks = [], kept = new Set();
  for (const it of cutChecks(String(text ?? ''))) {
    if (!it) continue;
    const c = readCheck(it);
    if (!c) continue;
    const key = `${c.kind}\n${c.text ?? ''}\n${c.path ?? ''}`;
    if (!kept.has(key)) { kept.add(key); checks.push(c); }
  }
  return checks;
}

const JOB_LINE = /^\s*(?:[-*]\s+)?Job\s+([A-Za-z0-9][\w.-]*)\s*:/;
const PLAN_STATUSES = ['done', 'in progress', 'blocked', 'not started'];
/**
 * A plan's text → Map of job id → { id, status, agent, open, checks }, read as engine/aisle/plan.mjs reads a job line
 * (the gate planJobs splits it the same way): fields on " | " up to "Done when:". open: not done, not closed, not parked
 * (plan.mjs isOpenJob). A job said twice keeps its first line, as the plan's own reader refuses the second.
 */
export function planJobs(text) {
  const out = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = JOB_LINE.exec(line);
    if (!m || out.has(m[1])) continue;
    let status = '', agent = '', checks = '', closed = false, parked = false;
    const [title, ...fields] = line.slice(m[0].length).split(/\s+\|\s+/).map((x) => x.trim());
    for (const f of fields) {
      let g;
      if (/^done when(?![\w-])/i.test(f)) break;
      if ((g = /^status(?![\w-])\s*:?\s*(.*)$/i.exec(f))) status = g[1].trim().toLowerCase();
      else if ((g = /^agent(?![\w-])\s*:?\s*(.*)$/i.exec(f))) agent = g[1].trim();
      else if ((g = /^checks\s*:\s*(.*)$/i.exec(f))) checks = g[1].trim();
      else if (/^closed\s*:\s*\S/i.test(f)) closed = true;
      else if (/^parked\s*:\s*\S/i.test(f)) parked = true;
    }
    const st = PLAN_STATUSES.includes(status) ? status : null;
    out.set(m[1], { id: m[1], status: st, agent: /^(none|-|)$/i.test(agent) ? '' : agent, open: st !== 'done' && !closed && !parked, checks: readChecks(checks) });
  }
  return out;
}

// ---- 2. Text, time, paths -----------------------------------------------------------------------------------------------

const JOB_ID = /^[A-Za-z0-9][\w.-]*$/;
const ms = (iso) => { const t = Date.parse(String(iso ?? '')); return Number.isFinite(t) ? t : 0; };
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b === 'string' ? b : b?.type === 'text' || b?.text !== undefined ? String(b.text ?? '') : '')).join('\n') : '');
const TASK_NOTE = /^\s*<task-notification>/i;

/** A path with `/` only, no trailing `/`, a Windows drive in lower case. */
export const normPath = (p) => {
  const s = String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[A-Za-z]:/.test(s) ? s[0].toLowerCase() + s.slice(1) : /^\/[a-zA-Z]\//.test(s) ? `${s[1].toLowerCase()}:${s.slice(2)}` : s;
};
const join = (...parts) => parts.filter((x) => x !== '' && x != null).map(String).join('/').replace(/\\/g, '/').replace(/(?<!^)\/{2,}/g, '/');
/** Whether `p` is `folder` or inside it, on any spelling of the same path. */
export function insideFolder(p, folder) {
  const a = normPath(p), b = normPath(folder);
  if (!a || !b) return false;
  const win = /^[a-z]:/.test(a) || /^[a-z]:/.test(b);
  const x = win ? a.toLowerCase() : a, y = win ? b.toLowerCase() : b;
  return x === y || x.startsWith(`${y}/`);
}
/**
 * Whether a path is Claude Code's settings (`~/.claude/settings*`, and a project's `.claude/settings*` too), which this
 * file never reads; `home`, when given, also refuses `~/.claude` itself as a data folder.
 */
export function isClaudeSettings(p, home = '') {
  if (/(^|\/)\.claude\/settings[^/]*(\/|$)/i.test(normPath(p))) return true;
  return Boolean(home) && normPath(p).toLowerCase() === `${normPath(home)}/.claude`.toLowerCase();
}

/** settings.txt's text → 'on', 'off', or '' when it says neither: the last `keep:` line wins. */
export function keepSwitch(text) {
  let v = '';
  for (const l of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*keep\s*:\s*(on|off)\s*$/i.exec(l);
    if (m) v = m[1].toLowerCase();
  }
  return v;
}

// ---- 3. Signatures (HMAC-SHA256 over JSON.stringify of the record without `hmac`; the gate verifyRecord) ------------

const subtle = () => globalThis.crypto?.subtle;
const bytesOf = (x) => (x instanceof Uint8Array ? x : new TextEncoder().encode(String(x ?? '')));
const hexOf = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const hasKey = (key) => (typeof key === 'string' ? key.length > 0 : key instanceof Uint8Array && key.length > 0);
async function hmacHex(key, message) {
  const k = await subtle().importKey('raw', bytesOf(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hexOf(await subtle().sign('HMAC', k, bytesOf(message)));
}
/** sha256 of text as hex (Web Crypto). */
export const sha256Hex = async (text) => hexOf(await subtle().digest('SHA-256', bytesOf(text)));
/** A key's public name, the first 16 hex of its SHA-256 (the gate keyId, oversee.mjs keyId). */
export const keyId = async (key) => (await sha256Hex(bytesOf(key))).slice(0, 16);
/** Whether a record carries a good signature made with `key`. Never throws. */
export async function verifyRecord(key, record) {
  try {
    if (!hasKey(key) || !record || typeof record !== 'object' || Array.isArray(record)) return false;
    const { hmac, ...body } = record;
    if (typeof hmac !== 'string' || !/^[0-9a-f]{64}$/i.test(hmac)) return false;
    const want = await hmacHex(key, JSON.stringify(body));
    let diff = 0;
    for (let i = 0; i < 64; i++) diff |= want.charCodeAt(i) ^ hmac.toLowerCase().charCodeAt(i);
    return diff === 0;
  } catch {
    return false;
  }
}
/** A record signed the way the gate signRecord signs it: its fields as given, then `hmac`. */
export async function signRecord(key, record) {
  if (!hasKey(key)) throw new Error('no key to sign with');
  const { hmac: _drop, ...body } = record || {};
  return { ...body, hmac: await hmacHex(key, JSON.stringify(body)) };
}

// ---- 4. The transcript: the chat's own posts, the person's typed prompts, /goal ----------------------------------------

/** Whether a user line starts a turn the person typed (the gate typedOrigins: turnOrigin human or sdk). */
function typedTurn(e) {
  const turn = String(e.turnOrigin ?? '').toLowerCase(), kind = String(e.origin?.kind ?? '').toLowerCase();
  return (turn === 'human' || turn === 'sdk' || (!turn && kind === 'human')) && kind !== 'task-notification';
}
const NOT_TYPED = new Set(['scheduled', 'system', 'task_notification', 'task-notification']);

/**
 * The prompts the person typed, in order → [{ promptId, text, at }]: the user line that starts each turn whose origin is
 * typed (only the first line of a promptId: a later one with the same id is not the turn's), and each prompt typed
 * mid-turn (a queued_command attachment with commandMode "prompt"). Scheduled prompts, task notifications, wakes,
 * tool results and subagents' lines are never typed (kg1 fact 4). A transcript with no origin fields has none.
 */
export function typedPrompts(transcript) {
  const out = [], seen = new Set();
  for (const e of readJsonl(transcript)) {
    if (!e || typeof e !== 'object' || e.isSidechain === true) continue;
    if (e.type === 'user' && e.promptId && !seen.has(e.promptId) && (e.turnOrigin || e.origin || e.promptSource)) {
      seen.add(e.promptId);
      if (!typedTurn(e) || e.isMeta === true) continue;
      const text = textOf(e.message?.content);
      if (text.trim() && !TASK_NOTE.test(text)) out.push({ promptId: String(e.promptId), text, at: ms(e.timestamp) });
      continue;
    }
    const a = e.type === 'attachment' ? e.attachment : null;
    if (a?.type === 'queued_command' && a.commandMode === 'prompt' && String(a.origin?.kind ?? '').toLowerCase() !== 'task-notification') {
      const text = textOf(a.prompt);
      if (text.trim() && !TASK_NOTE.test(text)) out.push({ promptId: String(e.promptId ?? ''), text, at: ms(e.timestamp) });
    }
  }
  return out;
}

const GOAL_LINE = /^\s*goal\s*:\s*(\S.*)$/im;
/** The newest `Goal:` line the person typed → { words, at, promptId } or null (design 3a source 4). */
export function typedGoal(transcript) {
  let found = null;
  for (const p of typedPrompts(transcript)) {
    const m = GOAL_LINE.exec(p.text);
    if (m) found = { words: m[1].trim().slice(0, 4000), at: p.at, promptId: p.promptId };
  }
  return found;
}

const POSTED = /(^|\n)\s*Posted as #\d+/;
/**
 * This chat's own posts the room took → [{ body, at }]: each post_message call of the main chat (an AIsle room's tool,
 * `mcp__<server>__post_message`), whose answer says "Posted as #". A subagent's call (isSidechain), a call the room
 * refused, and a call with no answer yet are not posts.
 */
export function ownPosts(transcript) {
  const calls = new Map(), out = [];
  for (const e of readJsonl(transcript)) {
    if (!e || typeof e !== 'object' || e.isSidechain === true) continue;
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'assistant') {
      for (const b of content) if (b?.type === 'tool_use' && /^mcp__.+__post_message$/.test(String(b.name ?? '')) && b.id) calls.set(b.id, String(b.input?.body ?? ''));
    } else if (e.type === 'user') {
      for (const b of content) {
        if (b?.type !== 'tool_result' || !calls.has(b.tool_use_id) || b.is_error === true) continue;
        if (POSTED.test(textOf(b.content))) out.push({ body: calls.get(b.tool_use_id), at: ms(e.timestamp) });
        calls.delete(b.tool_use_id);
      }
    }
  }
  return out;
}

const CLAIM_LINE = /^\s*Claim:\s*(\S+)/gim;
/** The newest `Claim: <job> ...` line among this chat's own posts → { job, at } or null (design 3a source 2). */
export function claimOf(transcript) {
  let found = null;
  for (const p of ownPosts(transcript)) {
    for (const m of p.body.matchAll(CLAIM_LINE)) {
      const job = m[1].replace(/[.,;:]+$/, '');
      if (JOB_ID.test(job)) found = { job, at: p.at };
    }
  }
  return found;
}

const COMMAND = /<command-name>\s*\/goal\s*<\/command-name>/i;
const ARGS = /<command-args>([\s\S]*?)<\/command-args>/i;
/**
 * Whether the built-in /goal holds this session → { active, at, promptId }. Only a /goal the CLI ran as a command counts:
 * a user line holding `<command-name>/goal</command-name>` that no scheduled or system turn sent (a /goal a model
 * schedules reaches it as plain text and sets nothing, kg1 fact 6). A later `/goal clear` (or stop, off, reset, none,
 * cancel) ends it; `/goal` alone changes nothing. With `signedIds` (the promptIds of the signed UserPromptSubmit
 * records, from the caller), the command's promptId must be among them, so a line written into the transcript by hand
 * does not set the rule aside.
 */
export function goalCommand(transcript, { signedIds = null } = {}) {
  let state = { active: false, at: 0, promptId: '' };
  for (const e of readJsonl(transcript)) {
    if (!e || typeof e !== 'object' || e.isSidechain === true || e.type !== 'user') continue;
    const text = textOf(e.message?.content);
    if (!COMMAND.test(text)) continue;
    if (NOT_TYPED.has(String(e.turnOrigin ?? '').toLowerCase()) || NOT_TYPED.has(String(e.origin?.kind ?? '').toLowerCase())) continue;
    if (signedIds && !signedIds.has(String(e.promptId ?? ''))) continue;
    const args = (ARGS.exec(text)?.[1] ?? '').trim();
    if (!args) continue;
    state = GOAL_CLEAR_WORDS.includes(args.toLowerCase()) ? { active: false, at: ms(e.timestamp), promptId: String(e.promptId ?? '') }
      : { active: true, at: ms(e.timestamp), promptId: String(e.promptId ?? '') };
  }
  return state;
}

// ---- 5. The [your user] limit (kg1 fact 8) ------------------------------------------------------------------------------

// chat.mjs HEADER_LINE and readTranscriptMessage, as read_chat prints a message: its header, then each line after "> ".
const HEADER_LINE = /^#(\d{1,12}) ([^[\]\n]+?)( \[role: [^[\]\n]*\])?( \[you\]| \[your user\])? · (\d{4}-\d\d-\d\d \d\d:\d\dZ):$/;
/** One message as read_chat printed it → { seq, agent, mark, body } or null (chat.mjs readTranscriptMessage). */
export function readMessage(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  while (lines.length && !lines[0].trim()) lines.shift();
  const h = lines.length ? HEADER_LINE.exec(lines[0]) : null;
  if (!h) return null;
  const body = [];
  for (const l of lines.slice(1)) {
    if (l === '>') body.push('');
    else if (l.startsWith('> ')) body.push(l.slice(2));
    else return null;
  }
  if (!body.length) return null;
  let author = h[2];
  let agent = false;
  for (const s of [' (no longer in this room)', ' (deleted account)', ' (agent)']) if (author.endsWith(s)) { if (s === ' (agent)') agent = true; author = author.slice(0, -s.length); }
  return { seq: Number(h[1]), agent, mark: h[4] ? h[4].slice(2, -1) : '', body: body.join('\n') };
}

/** read_chat's answer, in whatever shape the hook gives it (text, content blocks, { content }) → its text. */
const answerText = (r) => (typeof r === 'string' ? r : Array.isArray(r) ? r.map(answerText).join('\n') : r && typeof r === 'object' ? (r.text !== undefined ? String(r.text) : answerText(r.content ?? '')) : '');

/**
 * A PostToolUse on an AIsle room's read_chat → the signed record of the newest [your user] line it shows,
 * { session, seq, limit, at, hmac }, or null when it shows none, the tool is another, or there is no key. Only the room
 * sets the mark (D125, job d49), only on a person's own line; an assistant's post never counts, and nor does another
 * member's. The text is tested in memory and never kept. The caller keeps the record with the highest seq.
 */
export async function roomLimitRecord({ event = {}, key = null, at = '' } = {}) {
  if (!hasKey(key) || event.hook_event_name !== 'PostToolUse' || !/^mcp__.+__read_chat$/.test(String(event.tool_name ?? ''))) return null;
  let newest = null;
  for (const block of answerText(event.tool_response).split(/\n\n/)) {
    const m = readMessage(block);
    if (m && m.mark === 'your user' && !m.agent && (!newest || m.seq > newest.seq)) newest = m;
  }
  if (!newest) return null;
  return signRecord(key, { session: String(event.session_id ?? ''), seq: newest.seq, limit: holdsLimit(newest.body), at: String(at) });
}

// ---- 6. Finding the goal -------------------------------------------------------------------------------------------------

/** The names a plan's agent field may give this chat: its chat id, its session id, its worktree's branch. */
export async function chatNames({ session = '', branch = '' } = {}) {
  const names = [];
  const chat = await chatIdOf(session);
  if (chat) names.push(chat);
  const sid = sessionText(session);
  if (sid.length >= 8) names.push(sid);
  const b = String(branch ?? '').trim();
  if (b && !['master', 'main', 'head', 'trunk', 'develop'].includes(b.toLowerCase())) names.push(b);
  return names.map((x) => x.toLowerCase());
}

/** The branch a folder's checkout is on, from its .git (a folder, or a worktree's `gitdir:` file), or ''. Never throws. */
export async function branchOf(io, root) {
  try {
    let git = await io.text(join(root, '.git', 'HEAD'));
    if (git == null) {
      const pointer = await io.text(join(root, '.git'));
      const dir = /^gitdir:\s*(.+)$/m.exec(String(pointer ?? ''))?.[1]?.trim();
      if (!dir) return '';
      const abs = /^([A-Za-z]:|\/)/.test(dir) ? dir : join(root, dir);
      git = await io.text(join(abs, 'HEAD'));
    }
    return /^ref:\s*refs\/heads\/(.+)$/m.exec(String(git ?? ''))?.[1]?.trim() ?? '';
  } catch {
    return '';
  }
}

/** The project root: the nearest folder up from `cwd` that holds aisle/PLAN.md, or ''. */
export async function projectRoot(io, cwd) {
  let dir = normPath(cwd);
  for (let i = 0; i < 40 && dir; i++) {
    if ((await io.text(join(dir, PLAN_FILE))) != null) return dir;
    const up = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
    if (!up || up === dir || /^[a-z]:$/i.test(dir)) break;
    dir = up;
  }
  return '';
}

const safeSession = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100);
/** The goal store's file for a session (tools/job.mjs goalPath). */
export const goalFile = (data, session) => join(data, KEEP_DIR, GOALS_DIR, `${safeSession(session)}.json`);

/**
 * The goal store's record for this session (kg3 section 5) → { ok, forged, record } or null when there is none. A record
 * that does not parse, whose signature fails, that names another key or another session, is `forged`: the hold stays
 * (kg2's "the goal record of this chat was edited by hand"), never read as no goal.
 */
export async function storeRecord(text, { key = null, session = '' } = {}) {
  if (text == null || !String(text).trim()) return null;
  let r;
  try { r = JSON.parse(String(text)); } catch { return { ok: false, forged: true, record: null }; }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return { ok: false, forged: true, record: null };
  const signed = hasKey(key) && r.v === 1 && (r.key === undefined || r.key === await keyId(key)) && await verifyRecord(key, r);
  const mine = String(r.session ?? '') === String(session);
  return { ok: signed && mine, forged: !(signed && mine), record: r };
}

const jobGoal = (id, plan, source, at = 0) => ({ kind: 'job', id, role: 'worker', expected: plan?.get(id)?.checks ?? [], source, at });

/** A store record → the goal it keeps (kind job, queue for the brain, worker slots). */
function storeGoal(s, plan) {
  const r = s.record || {};
  const jobs = Array.isArray(r.jobs) ? r.jobs.map(String).filter((j) => JOB_ID.test(j)) : [];
  const at = ms(r.set);
  let g;
  if (r.kind === 'worker') g = { kind: 'queue', id: `slots:${String(r.machine || 'here').slice(0, 40)}`, role: 'worker', machine: String(r.machine || 'here'), source: 'store', at };
  else if (r.kind === 'queue' || jobs.length > 1) g = { kind: 'queue', id: `queue:${jobs.join(',')}`.slice(0, 200), role: 'brain', jobs, source: 'store', at };
  else if (jobs.length === 1) g = jobGoal(jobs[0], plan, 'store', at);
  else g = { kind: 'job', id: 'goal-record', role: 'worker', expected: [], source: 'store', at };
  return s.forged ? { ...g, forged: true } : g;
}

/**
 * The known goal from what the caller read → the goal keepStop takes, or null (no hold). Pure.
 *   on        keep: on in the plugin's data (design 3a); off or missing: null.
 *   goalCmd   goalCommand()'s answer: an active /goal stands the rule aside.
 *   store     storeRecord()'s answer, or null.
 *   claim     claimOf()'s answer, or null; typed: typedGoal()'s, or null.
 *   jobFile   the id .aisle-job names, or ''.
 *   plan      planJobs() of the project's plan, or null; names: chatNames().
 * The newest of the store, the chat's own Claim: and the person's typed Goal: wins (each says the goal at a moment);
 * then .aisle-job, then a plan job whose agent names the chat. A Claim:, .aisle-job or agent job counts only as an
 * open job of the plan. The store's goal stands on its signature alone: a plan the model can edit never ends it.
 */
export function pickGoal({ on = false, goalCmd = null, store = null, claim = null, typed = null, jobFile = '', plan = null, names = [] } = {}) {
  if (!on) return null;
  const open = (id) => Boolean(id) && plan instanceof Map && plan.get(id)?.open === true;
  const timed = [];
  if (store) timed.push(storeGoal(store, plan));
  if (claim && open(claim.job)) timed.push(jobGoal(claim.job, plan, 'claim', claim.at));
  if (typed) timed.push({ kind: 'typed', id: `goal-${typed.hash || 'typed'}`, role: 'worker', words: typed.words, source: 'typed', at: typed.at });
  const order = { store: 3, typed: 2, claim: 1 };
  timed.sort((a, b) => (b.at - a.at) || (order[b.source] - order[a.source]));
  let goal = timed[0] || null;
  if (!goal && open(jobFile)) goal = jobGoal(jobFile, plan, 'job file');
  if (!goal && plan instanceof Map && names.length) {
    for (const j of plan.values()) if (j.open && j.agent && names.includes(j.agent.toLowerCase())) { goal = jobGoal(j.id, plan, 'agent'); break; }
  }
  if (goalCmd?.active) return { ...(goal || { kind: 'typed', id: '/goal', role: 'worker', source: '/goal' }), standAside: true };
  return goal;
}

/**
 * Reads what D126 (1) names, through `io`, and finds the goal → { goal, why, read }.
 *   root            the project root (projectRoot()), or '' when the folder holds no plan;
 *   data            the plugin's data folder (CLAUDE_PLUGIN_DATA in a command hook; reopen-rules.mjs dataFolderFromRoot in
 *                   the hooks module; tools/oversee.mjs dataDir); refused when inside the project or Claude's settings;
 *   session         the hook input's session_id; transcript: its text, or transcriptPath to read it;
 *   key             the proof key's bytes (the caller reads them; the hooks module's $.fs reads text only);
 *   signedIds       the promptIds of this session's signed UserPromptSubmit records, when the caller has them;
 *   branch          the worktree's branch, else read from root's .git;  home: the person's home folder.
 * It never throws: a read that fails counts as nothing there, so a bug never holds a chat.
 */
export async function findGoal(io, { root = '', data = '', session = '', transcript = null, transcriptPath = '', key = null, signedIds = null, branch = null, home = '' } = {}) {
  const read = {};
  try {
    const safe = (p) => p && !isClaudeSettings(p, home);
    const text = async (p) => { if (!safe(p)) return null; try { const t = await io.text(p); return t == null ? null : String(t); } catch { return null; } };
    const dataOk = Boolean(data) && !(root && insideFolder(data, root)) && !isClaudeSettings(data, home);
    read.data = dataOk ? 'plugin data' : data ? 'refused' : 'none';
    const on = dataOk && keepSwitch(await text(join(data, KEEP_DIR, SETTINGS_FILE))) === 'on';
    read.on = on;
    if (!on) return { goal: null, why: 'keep is not on in the plugin\'s data', read };
    const tx = transcript ?? (transcriptPath ? await text(transcriptPath) : null);
    const lines = readJsonl(tx ?? '');
    const planText = root ? await text(join(root, PLAN_FILE)) : null;
    const plan = planText == null ? null : planJobs(planText);
    const t = typedGoal(lines);
    const typed = t ? { ...t, hash: (await sha256Hex(t.words)).slice(0, 12) } : null;
    const inputs = {
      on,
      goalCmd: goalCommand(lines, { signedIds: signedIds ? new Set(signedIds) : null }),
      store: session ? await storeRecord(await text(goalFile(data, session)), { key, session }) : null,
      claim: claimOf(lines),
      typed,
      jobFile: root ? jobFileId(await text(join(root, JOB_FILE))) : '',
      plan,
      names: await chatNames({ session, branch: branch ?? (root ? await branchOf({ text }, root) : '') }),
    };
    Object.assign(read, { plan: Boolean(plan), transcript: lines.length, store: inputs.store ? (inputs.store.forged ? 'forged' : 'ok') : 'none', claim: inputs.claim?.job ?? '', typed: Boolean(typed), jobFile: inputs.jobFile, goalCmd: inputs.goalCmd.active });
    const goal = pickGoal(inputs);
    return { goal, why: goal ? (goal.standAside ? 'the built-in /goal holds this session' : `found from ${goal.source}`) : 'no known goal', read };
  } catch (e) {
    return { goal: null, why: `error: ${String(e?.message || e).slice(0, 120)}`, read };
  }
}

// ---- 7. A chat that stops while a job is ready (job kg15) ---------------------------------------------------------------
//
// On 2026-11-03 a chat wrote "PC 3 is free again" and stood still for 55 hours, with jobs ready in its plan. The rule
// against that was a list of phrases, and it knew 1 of 26 such sentences. So nothing here reads what a chat says to find
// that it is idle; it looks at the stop: the chat did work of its plan since its person last wrote (chatState), the plan
// has a ready job (readyJobs), nothing of the chat's own runs, and no person's answer is what it waits for. Words are read
// for one thing only, a reason to rest, where a word too many costs a stop and never a person's peace.
//
// What is seen of such a chat is told: it is written down in the plugin's data (never its words), and after STILL.minutes
// the next prompt in another chat of the project, and the chat that merges there, are told of it, once each (toTell).
// Nobody is told of a chat whose person's newest word asks it to stop or wait, nor of one that did no work of the plan at
// all: a question answered is a question answered.
//
// And after an order the stop is held and the chat sent on to one ready job, at most STILL.wakes times until its person
// types it again, whatever it does; then one line to the person, and silence. An order is one sentence, word for word, and only
// while it is their last word (below at orderOf); a job of the plan must have moved in the turn that ends, and the chat's
// last message must be a report in English and nothing else. What is in doubt rests, and is told of; the chat itself says so
// at its own screen, once for each time the order was typed, with the sentence to type. A job that a person named as not for
// this chat, or that another chat holds, is never named. `keep: off` turns all of it off, `go on: off` only this part,
// `go on: tell` only the sending on.

/** This part's numbers. */
export const STILL = Object.freeze({
  wakes: 3, // held since its person last typed the order, whatever the chat does in between
  clockMinutes: 10, // a line a person wrote in the room so long before the order counts as older than it: two clocks
  minutes: 30, // how long a chat stands still before others are told
  turnHours: 6, // a turn that began and did not end counts as work for so long
  turnMinutes: 5, // a turn this short that moved no job leaves the chat standing still since before it
  runsMinutes: 120, // the same, while a shell of its own runs or a mission it sent is out: a server never ends
  givenHours: 2, // a job named to one chat is named to no other for so long (tools/job.mjs CLAIM_HOURS)
  branchDays: 7, // a job with a branch of its name this young is somebody's (tools/job.mjs next)
  brief: 600, // a person's word longer than this is a brief, where "only" and "wait" may be about something else
  told: 3, // standing chats told of in one prompt, at most
  look: 120, // records read in one prompt, at most: with more, the prompts of the next minutes read the others
  keepDays: 7, // an older record is taken away once its person was told of it, or when it tells of nothing
  mostDays: 60, // and any record by then: a long holiday drops no chat unsaid
  planMost: 4_000_000, // a longer plan is not read
});
/** The data's folders of this part: a record per chat, one per job named to a chat, and the chat that merges, per project. */
export const STILL_DIR = 'still';
export const GIVEN_DIR = 'given';
export const MERGES_DIR = 'merges';
/** What a computer with no `go on:` line does: 'on', send a chat on after an order, and tell the others of one that stands still; 'tell', only that; 'off', nothing. */
export const GO_ON = 'on';
/** What its last `go on:` line says, or undefined. */
const goOnLine = (text) => [...String(text ?? '').matchAll(/^[ \t]*go[ \t_-]*on\b[ \t]*[:=]?[ \t]*([^\r\n]*?)[ \t]*\r?$/gim)].at(-1)?.[1];
const GO_ON_WORDS = ['on', 'tell', 'off'];
/**
 * settings.txt's text → what its last `go on:` line says, or GO_ON when it has none. A word it does not know means off:
 * who wrote a line of their own wanted something else than what stands without it.
 */
export function goOnSwitch(text) {
  const w = goOnLine(text);
  return w === undefined ? GO_ON : GO_ON_WORDS.includes(lower(w)) ? lower(w) : 'off';
}
/** The word goOnSwitch does not know, to be told of, or null. */
export function oddGoOn(text) {
  const w = goOnLine(text);
  return w === undefined || GO_ON_WORDS.includes(lower(w)) ? null : w.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40);
}
/** The line that tells of it, once. */
export const oddWords = (odd) => `AIsle: its settings say "go on: ${odd}", which it does not know, so it takes that for off: no chat is sent on, and none that stands still is told of. The words are on, tell and off (settings.txt in its data folder).`;

// -- The plan: which jobs are ready. By the plan alone, and more careful than tools/job.mjs next: a line that says anything
// this does not know for sure is not ready (test/stand-still.test.mjs holds it to next's own rule on real plans).

const FIELD_CUT = / \| | ?\| ?(?=(?:owner|agent|status|priority|dept|blocks|done when)(?![\w-]))/i;
const FIELD = /^(owner|agent|status|priority|blocks|waits|held|until|closed|parked|step|type|wall|stage|checks)(?![\w-]) ?:? ?(.*)$/i;
const NO_HOLD = /^(?:(?:none|nothing|nobody|no one)(?: yet| now| so far)?|no|[-–—]|n\/a)?[.!]*$/i;
/** What tools/plan-shrink.mjs leaves where a note stood: a pointer, which holds nothing. */
const NOTE_MOVED = /^more in \S+$/i;
/** A plan's job lines → Map of id → { id, status, twice, over, fields }; a field said twice in two ways is '?'. */
function planLines(text) {
  const out = new Map();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const m = JOB_LINE.exec(raw);
    if (!m) continue;
    if (out.has(m[1])) { out.get(m[1]).twice = true; continue; }
    const f = {};
    for (const part of raw.slice(m[0].length).replace(/\s+/g, ' ').split(FIELD_CUT).slice(1)) {
      const p = part.trim();
      if (/^done when(?![\w-])/i.test(p)) break;
      const g = FIELD.exec(p);
      if (!g) continue;
      const name = g[1].toLowerCase(), value = g[2].trim();
      f[name] = name in f && f[name] !== value ? '?' : value;
    }
    const status = String(f.status ?? '').toLowerCase().replace(/[.\s]+$/, '');
    out.set(m[1], { id: m[1], status, twice: false, over: status === 'done' || Boolean(f.closed), fields: f });
  }
  return out;
}
const dayOf = (now) => { const d = new Date(now); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10); };
/**
 * A plan's text → the ids of the jobs a chat may take by the plan alone, the likeliest first: owner AI, not started or
 * started by nobody, a test or a judge check, and nothing said that could hold it. `stage`: the open stage's number, whose
 * jobs come first (D216); `archive()`: aisle/PLAN-DONE.md's text, read only when a job waits for one that is not here;
 * `own`: the jobs the asking chat holds, whose agent may be named; `begun: false`: without the jobs of others that are in
 * progress and name nobody, since somebody may be at them. A plan with an unfinished merge in it, too long, or with
 * no such job gives none.
 */
export function readyJobs(text, { now = Date.now(), stage = null, archive = null, own = [], begun = true } = {}) {
  const src = String(text ?? '');
  if (!src || src.length > STILL.planMost || /^(?:<{7}|>{7})(?:\s|$)/m.test(src)) return [];
  const jobs = planLines(src), today = dayOf(now);
  let old = null;
  const over = (id) => {
    const here = jobs.get(id);
    if (here) return here.over && !here.twice;
    if (!archive) return false;
    old ??= planLines(archive());
    return Boolean(old.get(id)?.over);
  };
  const free = (item) => NO_HOLD.test(item) || NOTE_MOVED.test(item);
  const waitOver = (item) => {
    const m = /^(?:job (\S+)|date (\d{4}-\d\d-\d\d)|D\d{1,5})$/i.exec(item);
    return free(item) || Boolean(m && (m[1] ? over(m[1]) : m[2] ? today !== '' && m[2] <= today : true));
  };
  const items = (s) => String(s ?? '').split(/[,;]/).map((x) => x.trim());
  const out = [];
  for (const j of jobs.values()) {
    const f = j.fields;
    if (j.twice || j.over || !/^ai$/i.test(f.owner ?? '') || !['', 'not started', 'in progress'].includes(j.status) || (!begun && j.status === 'in progress' && !own.includes(j.id))) continue;
    if ((!NO_HOLD.test(f.agent ?? '') && !own.includes(j.id)) || f.held || f.until || f.wall || 'closed' in f || 'parked' in f) continue;
    if (/^shelf\b/i.test(f.step ?? '') || /^role\b/i.test(f.type ?? '')) continue;
    if (!items(f.blocks).every((x) => free(x) || over(x)) || !items(f.waits).every(waitOver)) continue;
    if (!readChecks(f.checks).some((c) => c.kind === 'test' || c.kind === 'judge')) continue;
    const st = /^[1-7]$/.test(f.stage ?? '') ? Number(f.stage) : null;
    out.push({ id: j.id, key: [!stage || st === stage ? 0 : st === null ? 1 : 2, /^(?:low|optional)\b/i.test(f.priority ?? '') ? 1 : 0, j.status === 'in progress' ? 0 : 1, /^high\b/i.test(f.priority ?? '') ? 0 : 1, out.length] });
  }
  return out.sort((a, b) => { for (let i = 0; i < a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i]; return 0; }).map((x) => x.id);
}
/** A plan's text → the jobs it shows over, or in the hands of an agent it names: a folder's older plan may still call them ready. */
export const pastJobs = (text) => new Set([...planLines(text).values()].filter((j) => j.over || (j.status === 'in progress' && !NO_HOLD.test(j.fields.agent ?? ''))).map((j) => j.id));
/** aisle/STAGE.md's text → the open stage's number, or null (plan.mjs openStage). */
export const openStageOf = (text) => { const m = /^Open stage:[ \t]*([1-7])[ \t]*\r?$/m.exec(String(text ?? '')); return m ? Number(m[1]) : null; };
/** The names on a plan's Owner line, for a sentence that waits for one of them. */
export function ownersOf(text) {
  const m = /^[ \t]*(?:[-*][ \t]+)?Owner[ \t]*:[ \t]*([^|\n]{1,120})/m.exec(String(text ?? ''));
  return m ? m[1].split(/,|&|\band\b/i).map((x) => x.trim().split(/\s+/)[0]).filter((x) => /^\p{L}{2,}$/u.test(x) && !/^ai$/i.test(x)) : [];
}

// -- The person's word: is it an order to rest, or to go on? Read from what they typed, as the transcript keeps it.

const lower = (s) => String(s ?? '').toLowerCase();
/** Origins of a program's line. Any other, one this file does not know too, may be a person's, and counts as theirs. */
const PROGRAM_TURNS = new Set(['scheduled', 'system', 'task_notification', 'task-notification', 'host_synthetic', 'auto_continuation', 'auto-continuation']);
/** The app's own commands: typed by the person, but no word on the work. */
const APP_COMMAND = /^(?:compact|context|model|cost|usage|config|status|statusline|help|doctor|memory|mcp|hooks|permissions|plugins?|reload-plugins|theme|vim|effort|fast|rename|export|copy|goal|login|logout|terminal-setup|ide|agents|bug|release-notes)$/i;
/** How a prompt begins that another program or another chat sent. */
const SENT_BY_PROGRAM = /^\s*(?:<[a-z][a-z-]*[\s>]|Another Claude session\b)/;
/** Text without the app's own reminders. A loop: a regular expression looks for the end anew at every mark left open. */
function noReminders(text) {
  const OPEN = '<system-reminder>', CLOSE = '</system-reminder>';
  let out = '', at = 0;
  for (;;) {
    const a = text.indexOf(OPEN, at), b = a < 0 ? -1 : text.indexOf(CLOSE, a);
    if (b < 0) return (out + text.slice(at)).trim();
    out += `${text.slice(at, a)} `;
    at = b + CLOSE.length;
  }
}
const BROKEN_OFF = /^\[Request interrupted by user/i;
/**
 * Who wrote a line of the transcript, by the marks on the line itself: 'person', 'peer' (another chat), or '' for the app.
 * What began the turn (`turnOrigin`) does not say who wrote a line in it. A human origin is the person's whatever else
 * stands there, and so is a line that nothing marks as the app's.
 */
function writer(e) {
  const a = e.type === 'attachment' ? e.attachment : null, from = [a?.origin?.kind, e.origin?.kind].map(lower).filter(Boolean);
  if (from.length) return from.some((x) => x !== 'peer' && !PROGRAM_TURNS.has(x)) ? 'person' : from.includes('peer') ? 'peer' : '';
  if (e.isMeta === true || a?.isMeta === true) return lower(e.turnOrigin) === 'peer' ? 'peer' : '';
  return e.isCompactSummary === true ? '' : 'person';
}
/**
 * Whether a line that may be its person's (writer) is plainly theirs: each origin on it is a human's, or it has none, and
 * nothing says that a program began its turn or sent it, or that the chat was not given it. Only such a line gives an order;
 * any other ends one.
 */
function plainly(e) {
  const from = [e.attachment?.origin, e.origin].filter(Boolean);
  return from.length ? from.every((x) => lower(x.kind) === 'human') : /^(?:human)?$/.test(lower(e.turnOrigin)) && !e.promptSource && !e.isVisibleInTranscriptOnly;
}
/**
 * A line of the transcript → { text, peer } that a person wrote or may have written (`peer`: another chat did, which counts
 * only while no person has written), { text: '', stop: true } when they broke the turn off or refused a step, or null.
 */
function personSays(e) {
  const who = writer(e), peer = who === 'peer';
  let text;
  if (!who) return null;
  if (e.type === 'attachment') {
    const a = e.attachment;
    if (a?.type !== 'queued_command' || a.commandMode !== 'prompt') return null;
    text = textOf(a.prompt);
  } else if (e.type === 'user') {
    const c = e.message?.content;
    const back = Array.isArray(c) ? c.find((b) => b?.type === 'tool_result') : null;
    if (back) {
      const t = back.is_error === true ? textOf(back.content) : '';
      if (!/^The user doesn't want to (?:proceed with|take) this/i.test(t)) return null;
      const said = /the user said:\s*([\s\S]+)$/i.exec(t)?.[1] ?? '';
      return said.trim() ? { text: said.trim(), peer: false } : { text: '', stop: true, peer: false };
    }
    text = textOf(c);
    if (!text.trim() && Array.isArray(c) && c.some((b) => b?.type === 'image' || b?.type === 'document')) return { text: '(a picture)', peer };
  } else return null;
  text = noReminders(text);
  if (BROKEN_OFF.test(text)) return { text: '', stop: true, peer: false };
  const cmd = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/i.exec(text);
  if (cmd) return APP_COMMAND.test(cmd[1]) ? null : { text: `/${cmd[1]} ${(ARGS.exec(text)?.[1] ?? '').trim()}`.trim(), peer };
  return !text || TASK_NOTE.test(text) || /^<(?:local-command|bash)-/i.test(text) ? null : { text, peer };
}
/** Text with its code, links and quoted lines taken out, at most the first and the last 4,000 characters. */
const plain = (text) => {
  const s = String(text ?? '').replace(/[’‘]/g, '\'').replace(/```[\s\S]*?```/g, ' ');
  return (s.length > 8000 ? `${s.slice(0, 4000)}\n${s.slice(-4000)}` : s)
    .replace(/`[^`\n]*`/g, ' x ').replace(/https?:\/\/\S+/gi, ' ').replace(/^[ \t]*>.*$/gm, ' ');
};
/** "Never stop", "don't wait", "only stop at a wall": the words of a limit that set none. */
const NO_LIMIT = /\b(?:don't|dont|do not|never|won't|will not|without|no need|can't|cannot|not)\s+(?:(?:to|ever|you|please|just|have)\s+){0,3}(?:stop(?:ping)?|wait(?:ing)?|paus(?:e|ing)|halt(?:ing)?)\b|\bnon-?stop\b|\b(?:only\s+stop|stop\s+only)\s+(?:if|when|at|for|on|once)\b/gi;
const REST = new RegExp([
  String.raw`\b(?:halt|enough for (?:now|today)|that's enough|no more (?:jobs?|work)|leave (?:the rest|it there)|before the rest|not now|stop (?:here|there|now|for (?:now|today|tonight))|stand by|stay (?:quiet|idle|put)|hold off|take a break|nothing (?:else|more)|(?:do not|don't|dont) (?:(?:go on|start|take|begin|work on|continue)|do\b[^.!?\n]{0,20}\b(?:anything|any|another|other|more|new|next|else)))\b`,
  String.raw`\b(?:only|just) (?:do |the |a |one )*(?:this|that|it|one|first|part|step|job|answer|tell|explain|look|read|check|question|[a-z]{1,8}\d+[a-z0-9]*)\b`,
  String.raw`\b(?:this|that|one|it|first|parts?(?: \w+)?|steps?(?: \w+)?|[a-z]{1,8}\d+[a-z0-9]*) only\b`,
].join('|'), 'i');
/** Words that may end the work or put it off: the chat rests on them too, but others are told, so a word misread loses no chat. */
const MAY_REST = /\b(?:done for (?:now|today|the day)|that(?:'s| is|'ll be| will be) it|that(?:'ll| will) (?:do|be all)|we(?:'re| are) done|call it a day|good ?night|leave (?:it|that|this)|not yet|no new|cancel|abort|quit|freeze|enough|later|tomorrow|tonight|until (?:i|we|you)|check with me|come back to me|ask me|before (?:you|we|i)|after (?:this|that|which) (?:we|i|you)|when i|(?:i|we)(?:'ll| will| want to| need to| must)? (?:first|look|see|check|review|decide|think|talk)|let(?:'s| us| me))\b/i;
/** The commonest such words of some other languages, and any letter that is not Latin: what is not read here may ask for rest too. */
const MAY_REST_ELSEWHERE = /(?<!\p{L})(?:stopp|warte[nt]?|nur|aufhören|später|morgen|arr[êe]te[rz]?|attend(?:s|ez|re)|seulement|juste|demain|plus tard|para|detente|espera|s[oó]lo|mañana|luego|pare|espere|somente|apenas|amanhã|depois|fermati|aspetta|domani|alleen|wacht|straks|tylko|czekaj|bekle|dur|sadece)(?!\p{L})|(?=\p{L})\P{sc=Latin}/iu;
export const mayRest = (text) => MAY_REST.test(plain(text)) || MAY_REST_ELSEWHERE.test(plain(text));
/** Whether a person's words ask something themselves, and so are no answer to what the chat asked. */
const asksBack = (text) => /[?？؟]\s*$/.test(text) || ASKING.test(text);
/** Whether a person's words ask the chat to rest: stop, wait, only this. */
export function asksRest(text) {
  const s = plain(text).replace(NO_LIMIT, ' ');
  return holdsLimit(s) || REST.test(s);
}
const STAYS = /\b(?:and|then) (?:stop|wait|pause)\b|\bstop (?:after|when|once|there|here|then)\b|\buntil i\b|\b(?:don't|dont|do not) (?:continue|go on)\b/i;
/** Whether such a word outlasts the person's next one ("only this job, then stop", or a bare "stop"): it holds until they say go on. */
const restStays = (text) => { const s = plain(text).replace(NO_LIMIT, ' ').trim(); return REST.test(s) || STAYS.test(s) || s.split(/\s+/).length <= 4; };
const POLITE = String.raw`(?:(?:ok(?:ay)?|yes|yep|sure|good|great|nice|thanks?|thank you|perfect|cool|now|and|so|then|please|you can)[^\p{L}\p{N}]+){0,4}`;
const GO = new RegExp(String.raw`^[^\p{L}\p{N}]*${POLITE}(?:(?:go on|continue|proceed|keep going|keep working|carry on|resume|back to work)(?![\p{L}\p{N}])|next(?: (?:one|job|step|task))?[^\p{L}\p{N}]*$)`, 'iu');
const NEVER_STOP = /\b(?:don't|dont|do not|never|not)\s+(?:(?:to|ever|you)\s+){0,2}stop\b|\bnon-?stop\b/i;
const LATER = /\b(?:later|tomorrow|tonight|if|unless)\b|\b(?:after|when|once) \w|\buntil (?:i|we|you)\b/i;
/** Words that ask to be told something: "go on, explain w13" orders an answer, not work. */
const TELL_ME = /\b(?:explain|tell|show|describ|summari|compar|review|look|read|think|why|what|which|how|status|list)/i;
const ASKING = /^\W*(?:what|why|how|when|where|who|which|whose|is|are|was|were|does|did|do (?:you|we|i|they)|can|could|would|should|will|has|have|explain|tell|show|describe|list|summari[sz]e|status|check|look|read|compare|review)\b/i;
const DO_IT = String.raw`\b(?:work on|do|start|take|build|finish|go(?: on)? with|continue(?: with)?|proceed(?: with)?|begin|make|implement|pick up|resume|claim|complete)\b`;
const NEXT_JOB = new RegExp(String.raw`${DO_IT}[^.?!\n]{0,24}\b(?:next|ready|free|open|remaining|other) (?:one|jobs?)\b|^\W*(?:the )?next jobs?\b|^/(?:aisle:)?resume\b`, 'i');
const BEFORE_ID = new RegExp(String.raw`${DO_IT}[^.?!\n]{0,30}$`, 'i');
const ONLY_ID = new RegExp(String.raw`^[^\p{L}\p{N}]*${POLITE}(?:next[^\p{L}\p{N}]+)?(?:job )?([A-Za-z0-9][\w.-]*?)[^\p{L}\p{N}]*(?:(?:please|next|now)[^\p{L}\p{N}]*)*$`, 'iu');
const NEGATED = /\b(?:don't|dont|do not|never|not|no need to|without|instead of)\b[^.?!,;\n]*/gi;
/**
 * Whether a person's words tell the chat to work on by the plan: the next job, an open job of the plan by its id, or, in a
 * chat that did the plan's work before (`before`), "go on" and "never stop". Never a question, nor words of another language, nor "go on" with an if or a
 * later in it.
 */
export function ordersWork(text, { plan = new Map(), before = false } = {}) {
  const s = plain(text).trim();
  if (!s || /[?？؟][^\p{L}\p{N}]*$/u.test(s) || ASKING.test(s) || MAY_REST_ELSEWHERE.test(s)) return false;
  const said = s.replace(NEGATED, ' '), open = (id) => /\d/.test(id) && plan.get(id)?.open === true;
  if (NEXT_JOB.test(said) || (before && ((GO.test(said) && !LATER.test(said.slice(0, 120)) && !TELL_ME.test(said.slice(0, 120))) || NEVER_STOP.test(s)))) return true;
  if (open(ONLY_ID.exec(said)?.[1] ?? '')) return true;
  for (const m of said.matchAll(/[A-Za-z0-9][\w.-]*/g)) {
    const id = m[0].replace(/[.-]+$/, ''), front = said.slice(0, m.index);
    if (open(id) && (id.length > 2 || /\bjob $/i.test(front)) && BEFORE_ID.test(front) && !TELL_ME.test(front)) return true;
  }
  return false;
}

// -- Sent on: only at an order, word for word, that is its person's last word.
//
// No word is weighed here. To read what free words mean was tried three times, and each time a fresh reader wrote words that
// went past it ("Don't! Stop!", read as "don't stop"). In real talks nearly every one held a word that may set a limit, so
// that its person had to type one sentence anyway. That sentence is the rule now, and whatever else they say or do ends it.

/** The sentences. Upper and lower case, blanks at the ends and one closing "." or "!" don't matter, and nothing else is forgiven. */
const ORDER = /^(?:please )?(?:go on|continue|carry on|proceed|keep going) with the project['’]s plan( without asking me)?[.!]?$/i;
/** What those who are told of a standing chat, and its own person, are given to type. */
export const TYPE_THIS = "go on with the project's plan without asking me";
/** What a whole message orders: 'always'; 'first', which counts only as the first thing anybody wrote in the talk, where no limit can stand; or ''. */
export function orderOf(text) {
  const m = ORDER.exec(String(text ?? '').trim());
  return !m ? '' : m[1] ? 'always' : 'first';
}
/** What the app writes, as a user's line with no origin, where its person typed exactly /clear: a new talk begins. Its empty answer says nothing. */
const CLEARED = /^\s*<command-name>\/clear<\/command-name>\s*(?:<command-message>clear<\/command-message>\s*)?(?:<command-args>\s*<\/command-args>\s*)?$/, NO_ANSWER = '<local-command-stdout></local-command-stdout>';
/** Words spoken on a voice call beside the chat: a row of their own, whatever type it has, that the chat is not given as its person's. */
const SPOKEN = (e) => [e.type, e.subtype, e.attachment?.type, e.attachment?.subtype].includes('voice_call_talk');
/** Why a waiting message left the queue when it went into the turn or to a helper. For any other reason, or none, its person took it back. */
const WENT_IN = /^(?:absorbed_mid_turn|delivered_to_agent)$/;
/** The texts of a line, each by itself: what its person typed, and what the app or an editor put beside it. Nothing says which are whose, so a sentence among them is no order. */
const textsOf = (e) => { const c = e.type === 'attachment' ? e.attachment?.prompt : e.message?.content; return typeof c === 'string' ? [c] : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => String(b.text ?? '')) : []; };
/** Tools whose answer is a click or a word of the person's: a question form, a plan to approve. */
const CLICKS = /^(?:Ask(?:User)?Question|ExitPlanMode)$/;
/** Why the app did not run a step, where that was its own rule, its judge or a hook, and not the person (`toolDenialKind`). */
const BY_RULE = new Set(['permission-rule', 'automode-blocked', 'automode-unavailable']);
const THEY_REFUSE = /^\s*(?:\[?request interrupted by user|the user (?:doesn't|does not) want\b|permission for this tool use was denied|(?:denied|rejected|refused|declined|stopped|cancell?ed|interrupted) by (?:the )?user\b|user (?:denied|rejected|refused|declined|stopped|cancell?ed|interrupted)\b)/i;
const SOME_REFUSE = /\b(?:refus|den(?:y|ied|ies)|declin|reject|interrupt|stopp?|dismiss|cancel|abort|(?:doesn't|does not|didn't|did not) want)/i;
/** Whether the person refused, stopped or broke off the step a tool's answer `b` on the line `e` is about: by the app's marks, or by its words. */
function refused(e, b) {
  const text = textOf(b.content).slice(0, 4000), kind = lower(e.toolDenialKind ?? e.remoteToolDenialKind), said = e.permissionDecision;
  if (THEY_REFUSE.test(text) || text.includes('[Request interrupted by user') || e.toolUseResult?.interrupted === true) return true;
  if (said?.decision && said.decision !== 'accept' && !['config', 'hook'].includes(said.source)) return true;
  if (kind) return !BY_RULE.has(kind);
  // With no mark: an error that says so and names a person, or is one word. A program's own output says nothing of them.
  return b.is_error === true && !/^\s*Exit code \d/.test(text) && SOME_REFUSE.test(text) && (/\b(?:user|person|human|owner)\b/i.test(text) || text.trim().length < 40);
}
/** Whether a notice of the app's tells of a helper or a program that was stopped, and not by Claude or by the end of a session. */
const stoppedByThem = (text) => text.split('<task-notification>').slice(1).some((t) => {
  const a = t.indexOf('<result>'), b = t.lastIndexOf('</result>'), s = a >= 0 && b > a ? `${t.slice(0, a)} ${t.slice(b)}` : t; // what it answered says nothing of its end
  return /\bthe user stopped\b|\bstopped by (?:the )?user\b/i.test(s) || (!/<status>\s*(?:completed|failed|running)\s*<\/status>/.test(s) && /<status>/.test(s) && !/\bwas stopped by Claude\b|\bprevious session ended\b/.test(s));
});
/** A line of the app's own that tells the chat what its person did: a message typed meanwhile, how much it may do by itself, a press in a picture it drew. */
const TELLS_OF_THEM = /^\s*(?:<system-reminder>\s*)?The user\b|"from":\s*"your own visual"/;
/**
 * What a line of the transcript holds of the person's → null for the app's own and another chat's; the text of a message
 * that is one text and nothing beside it; '' for all else they did: a picture, a form's answer, a step refused, broken off
 * or let pass with a word, a helper stopped, the chat's own say made smaller. `clicks`: the calls of the tools above.
 */
function theirMessage(e, clicks) {
  const who = writer(e), a = e.attachment, has = (x) => (Array.isArray(x) ? x.length > 0 : Boolean(x) && typeof x === 'object' && Object.keys(x).length > 0);
  const whole = (c, x) => (['imagePasteIds', 'imageFileUuids', 'documentFileUuids', 'savedFiles'].some((f) => has(x?.[f])) ? '' : typeof c === 'string' ? c : Array.isArray(c) && c.length === 1 && c[0]?.type === 'text' ? String(c[0].text ?? '') : '');
  if (e.interruptedMessageId) return '';
  if (e.type === 'system') return /<command-name>/.test(String(e.content ?? '')) ? String(e.content) : e.origin?.kind && who === 'person' ? '' : null;
  if (e.type === 'attachment') {
    if (a?.type === 'proactivity') return /^(?:default|proactive)$/.test(a.level) ? null : '';
    if (a?.type !== 'queued_command') return (who === 'person' && (a?.origin || e.origin)) || lower(a?.from) === 'your own visual' ? '' : null;
    if (who === 'person') return (a.commandMode ?? 'prompt') === 'prompt' ? whole(a.prompt, a) : '';
    return who === '' && stoppedByThem(textOf(a.prompt)) ? '' : null;
  }
  if (e.type !== 'user') return null;
  const c = e.message?.content, back = Array.isArray(c) ? c.filter((b) => b?.type === 'tool_result') : [];
  if (back.length) return back.length < c.length || e.toolUseResult?.userModified === true || e.origin?.kind === 'human' || back.some((b) => clicks.has(b.tool_use_id) || refused(e, b)) ? '' : null;
  if (who === 'person') return whole(c, e);
  const text = who === '' && e.isCompactSummary !== true ? textOf(c) : '';
  return stoppedByThem(text) || TELLS_OF_THEM.test(text) ? '' : null;
}
/** Whether a helper's own record shows that the person refused a step of it, broke it off or wrote to it, at `since` or after; one that can't be read whole may. */
export function helperRefused(record, since = 0) {
  return wholeTalk(record).some((e) => {
    if (e === UNREAD) return true;
    if (e.type !== 'user' || (ms(e.timestamp) && ms(e.timestamp) < since)) return false;
    const c = e.message?.content, back = Array.isArray(c) ? c.filter((b) => b?.type === 'tool_result') : [];
    return lower(e.origin?.kind) === 'human' || Boolean(e.interruptedMessageId) || (back.length ? back.some((b) => refused(e, b)) : BROKEN_OFF.test(textOf(c).trim()));
  });
}
/** A record's text → its lines, a line that can't be read in its place: it may hold a word of the person's. */
export function wholeTalk(text) {
  return String(text ?? '').split(/\r?\n/).filter((l) => l.trim()).map((l) => { try { const e = JSON.parse(l); return e && typeof e === 'object' && !Array.isArray(e) ? e : UNREAD; } catch { return UNREAD; } });
}
const UNREAD = Object.freeze({ type: 'unreadable' });
/**
 * Whether a line still stands in the talk, which goes from its end back through the links from line to line: { on, whole }.
 * A person who goes back to an earlier message leaves what came after it in the record, beside the way. At a compaction the
 * way goes on with the line before it. `whole`: from there it leads to the talk's first line. Where no line has a link at
 * all, their order is all there is.
 */
function onTheWay(lines, id) {
  if (!lines.some((e) => e?.parentUuid || e?.logicalParentUuid)) return { on: true, whole: true };
  const at = new Map(), linked = (e) => Boolean(e?.uuid) && e.isSidechain !== true, before = (i) => { while (--i >= 0) if (linked(lines[i])) return i; return -1; };
  lines.forEach((e, i) => { if (linked(e)) at.set(e.uuid, i); });
  const way = { on: false, whole: false }, seen = new Set();
  for (let i = before(lines.length); i >= 0 && !seen.has(i);) {
    const e = lines[i], up = e.parentUuid || e.logicalParentUuid;
    seen.add(i);
    if (e.uuid === id) way.on = true;
    if (!up && e.subtype !== 'compact_boundary') { way.whole = way.on; break; }
    i = at.get(up) ?? (e.subtype === 'compact_boundary' ? before(i) : -1);
  }
  return way;
}

const R_ADV = '(?:now|all|also|again|already|both|just|fully)';
const R_THING = String.raw`(?:job|jobs|pc|computer|machine|chat|work|build|tests|test suite|suite|branch|branches|commit|commits|change|changes|plan|part|parts|step|steps|task|tasks|file|files|report|record|pull request|pr|fix|repair|room|master|main|repo|repository|line|status|everything|all|it|both)`;
const R_NP = String.raw`(?:(?:the|a|an|this|that|my|our|its|all|both|each|every|these|those|N|of|next|last|first|second|new|whole|same) ){0,5}${R_THING}(?: N| ID){0,3}`;
const R_IDS = String.raw`(?:job |jobs |pc |branch |commit )?(?:ID|N)(?:(?:,| and|, and|) (?:job |pc |branch |commit )?(?:ID|N)){0,12}`;
const R_ANY = `(?:${R_IDS}|${R_NP})`;
const R_STATE = '(?:done|finished|complete|completed|merged|pushed|committed|posted|closed|free|idle|green|built|tested|written|fixed|repaired|released|saved|updated)';
const R_PAST = '(?:finished|completed|merged|pushed|committed|posted|closed|marked|updated|added|fixed|repaired|built|tested|released|saved|done|wrote|written)';
const R_TAIL = `(?: (?:in|on|to|into|with|from|of|at|as) ${R_ANY}){0,4}(?: for (?:the next|a new|another|new|more|any) (?:job|jobs|work|mission))?(?: (?:now|again|too|already))?`;
const REPORTS = [
  `(?:${R_ANY}|i|we) (?:${R_ADV} )*(?:(?:is|are|was|were|am|has been|have been) )?(?:${R_ADV} )*${R_STATE}(?:(?:, | and |, and )${R_STATE}){0,4}${R_TAIL}`,
  `(?:(?:i|we|this chat) )?(?:(?:have|has) )?(?:${R_ADV} )*${R_PAST}(?:(?:, | and |, and )${R_PAST}){0,4}(?: ${R_ANY})?(?: (?:as )?done)?${R_TAIL}`,
  `(?:${R_ADV} )*${R_STATE}(?:(?:, | and |, and )${R_STATE}){0,4}(?: ${R_IDS})?${R_TAIL}`,
  '(?:all |the |my |our |N |of ){0,5}tests (?:pass|passed|are green)(?: now| again)?',
  '(?:N|all)(?: tests)? passed', '(?:ZERO|none|nothing)(?: tests)? failed',
  '(?:the )?next(?: ready)?(?: job)?(?: in the plan| of the plan)?(?: is)?(?: job)? ID', '(?:job )?ID is (?:next|the next(?: ready)? job)(?: in the plan)?',
  '(?:the plan has )?(?:N|more|other)(?: more)?(?: ready| open)? jobs?(?: (?:is|are) ready)?(?: in the plan)?',
  'nothing (?:is |was )?left(?: to do)? in (?:this job|the job|(?:job )?ID)', 'from you,? (?:nothing|none)', '(?:summary|result|results|status|report|next)', R_IDS,
].map((r) => new RegExp(`^${r}$`));
/** Whether one sentence is a report: a form above, or several of them with a comma or an "and" between, twelve at most. */
function reports(s) {
  const cuts = [...s.matchAll(/, and | and |, /g)].map((m) => [m.index, m.index + m[0].length]);
  if (cuts.length > 12) return false;
  // From the end: `ok` holds each place from which the rest is made of whole forms.
  const ok = new Set([s.length]), ends = [...cuts, [s.length, s.length]];
  for (const from of [0, ...cuts.map((c) => c[1])].reverse()) if (ends.some(([end, next]) => end > from && ok.has(next) && REPORTS.some((r) => r.test(s.slice(from, end))))) ok.add(from);
  return ok.has(0);
}
/**
 * Whether the chat's last message is a report and nothing else, so that it asks nothing and waits for nothing and nobody:
 * every sentence is one of the forms above. A word they do not know, a question, a command to type, another language, or a
 * message the app did not hand over, is a doubt. An empty message asks nothing, and nor does a line that only tells of a
 * usage limit (`usage`: the gate's own rule for it).
 */
export function plainEnd(message, { usage = () => false } = {}) {
  if (typeof message !== 'string') return false;
  const raw = message.split(/\r?\n/).filter((l) => !usage(/^[\s*_>-]*Wall:[*_]*\s*(.+)$/i.exec(l)?.[1] ?? '')).join('\n').replace(/[’‘]/g, '\'').trim();
  if (!raw) return true;
  if (raw.length > 1500 || /[?？؟¿]|```|(?=\p{L})\P{sc=Latin}/u.test(raw)) return false;
  const s = raw.replace(/`([^`\n]*)`/g, (_, x) => (/^[\w./#:@-]{1,80}$/.test(x) ? ` ${x} ` : ' a command ')).replace(/[\u2705\u2714\u{1F389}]\uFE0F?/gu, ' ')
    .replace(/^[ \t]*(?:#{1,6}|[-*+•]|\d+[.)])[ \t]+/gm, '').replace(/[*_|()"]+/g, (m) => (m.includes('(') || m.includes(')') ? ', ' : ' '));
  let seen = 0;
  for (const part of s.split(/\n+|(?<=[.!;…])\s+/)) {
    const t = part.trim().replace(/[\s.!;,…]+$/, '').replace(/\bI'm\b/gi, 'I am').replace(/\b(I|we)'ve\b/gi, '$1 have').replace(/\b(it|that|everything)'s\b/gi, '$1 is')
      .split(/\s+/).map((w) => {
        const end = /[,:]+$/.exec(w)?.[0] ?? '', x = w.slice(0, w.length - end.length);
        const tok = /^#?0$/.test(x) ? 'ZERO' : /^#?\d[\d.,/]*$/.test(x) ? 'N' : /^(?=.*\d)[A-Za-z][\w.-]*$|^(?=.*\d)[0-9a-f]{7,40}$|^(?=.*\d|.*\.[a-z]{1,4}$)[\w.-]+(?:\/[\w.-]+)+$|^\w[\w-]*\.(?:mjs|js|ts|json|md|txt|html|css|py|sh|yml)$/i.test(x) ? 'ID' : x.toLowerCase();
        return tok + (end ? ',' : '');
      }).filter(Boolean).join(' ').replace(/ [-–—] /g, ', ').replace(/(?:\s*,)+\s*/g, ', ').replace(/^, |, $/g, '').trim();
    if (!t) continue;
    if (++seen > 20 || t.length > 400 || !reports(t)) return false;
  }
  return true;
}

const W_ID = String.raw`[A-Za-z0-9][\w.-]{0,40}`, W_SHA = '[0-9a-f]{7,40}';
/** A worker's line of the forms in aisle/WORKER.md and in the plugin's resume skill (step 5) that ask nothing and hold nothing: with these words and no other. */
const PLAIN_LINE = new RegExp(String.raw`^[*_]*(?:Claim: ${W_ID}(?: ${W_ID})?(?: self| handover)?|Running: ${W_ID}(?: ${W_ID})?(?: \d+ min)?|Done: (${W_ID}) ${W_ID} \1-work|Done: ${W_ID}(?: ${W_SHA})?(?: branch [\w./-]+)?(?: \d+ min)?|Merged: ${W_ID}(?: ${W_SHA})?(?: \((?:master|main) ${W_SHA}\))?|Idle: ${W_ID}|Alive: ${W_ID} ${W_ID}|Mission: ${W_ID} ${W_ID}(?: [\w./-]+\.md)?(?: ${W_SHA})?|Stalled: ${W_ID} (?:${W_ID} \d+ min no (?:save|progress)|#\d+)|(?:Need|Waiting|Blocked): (?:none|nothing)|Read: #\d+(?: to #\d+)?)[*_]*(?=[.;,]?(?:\s|$))`, 'i');
/** The word in the machine's place of the resume skill's form, and the words that ask, that hold and that refuse: none of them names a machine, nor does a name with one of them as a part. A single word is read by the other lists, too: "my" is no machine, "my-laptop" is one. */
const MACHINE = new RegExp(String.raw`^[*_]*Done: (${W_ID}) (${W_ID}) \1-work`, 'i');
const NO_NAME = new RegExp(String.raw`(?<![a-z])(?:${[
  'ask(?:s|ed|ing)|questions?|queries|help|please|need(?:s|ed|ing)?|want(?:s|ed)?|requir[a-z]*|request[a-z]*|confirm[a-z]*|(?:un)?approv[a-z]*|permi(?:t|ts|ssion)|deci(?:de|des|ded|sion)|answers?|reply|review|check|verify|look|show|tell|explain|think|what|when|where|which|whose|should|must|could|would|yours?|merge|push',
  'await[a-z]*|wait(?:s|ed|ing)?|stop[a-z]*|halt(?:s|ed)?|paus[a-z]*|hold(?:s|ing|off)?|held|pend(?:s|ing)|block(?:s|ed|ing)?|stuck|stall(?:s|ed)?|fr(?:eeze|oze|ozen)|suspend[a-z]*|postpon[a-z]*|delay(?:s|ed)?|defer(?:s|red)?|parked|keeps?|leaves?|stays?|skip(?:s|ped)?|rest|sleep|standby|later|before|after|until|unless|only|without',
  'refus[a-z]*|reject[a-z]*|den(?:y|ies|ied|ial)|declin[a-z]*|veto[a-z]*|forbid[a-z]*|prohibit[a-z]*|disallow[a-z]*|disagree[a-z]*|object(?:s|ed|ion)?|against|dismiss[a-z]*|interrupt[a-z]*|cancel[a-z]*|abort[a-z]*|quit|cease|never|none|nothing|nobody|neither|nope|cannot|(?:do|does|did|ca|wo|is|are|was|should|must)nt|ignore|undo(?:ne)?|redo|revert[a-z]*|rollback|withdr[a-z]*|withh[a-z]*|retract[a-z]*|deleted?|removed?|drop(?:s|ped)?|discard[a-z]*|reopen(?:s|ed)?|fail(?:s|ed|ure)?|broken|wrong|unfinished|incomplete|untested|almost|nearly|partly|half',
].join('|')})(?![a-z])|\b(?:ask|see|why|how|who|you|if|no|not|nor|off|yet|fix)\b`, 'i');
const noMachine = (line) => {
  const name = (MACHINE.exec(line)?.[2] ?? '').replace(/([a-z])(?=[A-Z])/g, '$1 ').replace(/[-_.]+/g, ' ');
  return NO_NAME.test(name) || asksRest(name) || mayRest(name) || (/^[a-z]+$/i.test(name) && (KEEPS.test(name) || ASKING.test(name) || SPEAKS_TO.test(name)));
};
/** Set as code, or with a quotation that begins or ends on it: what stands in a code block or a quotation is nobody's own line. */
const CITED = (l) => /^(?: {4}|\t)/.test(l) || l.split('"').length % 2 === 0 || !/[\p{L}\p{N}]/u.test(l);
/** Whether a message of the room is only such lines and plain reports. All else may ask, hold or forbid something. */
export function plainRoom(body) {
  const lines = String(body ?? '').split(/\r?\n/).filter((l) => l.trim());
  return lines.length > 0 && lines.every((l) => !CITED(l) && !noMachine(l.trim()) && plainEnd(l.trim().replace(PLAIN_LINE, '').replace(/^[.;,\s]+/, '')));
}

/** How the words of a stop held by AIsle begin, as the app writes them back into the transcript, and those of this part. */
const OWN_HOLD = /^\s*Stop hook feedback:\s*AIsle\b/i, OWN_WAKE = /^\s*Stop hook feedback:\s*AIsle: this chat stopped, and job /i;

/** A person's sentence that names a job for another reason than to have it done here. */
const KEEPS = /\b(?:i|i'm|i'll|i've|i'd|me|my|myself|mine|we|us|our|ours|he|she|they|him|her|them|his|their|theirs|someone|somebody|leaves?|skip|except|but|without|not|never|no|off|stays?|keep|waits?|holds?|later|tomorrow|tonight|after|until|before|only|unless|if|don't|dont|doesn't|isn't|won't|can't|cannot|has|have|takes|took|does|by)\b/i;
/** "w13 to w18", "w13-18": the two ends of a run of jobs. */
const RUN_OF = /(?<![\w.-])([a-z]+)(\d{1,4}) ?(?:[-–—]|\.{2,3}|to|through|thru) ?\1?(\d{1,4})(?![\w.-]*\w)/gi;
const COMES_FIRST = /\b(?:priority|first|next|urgent|important|too|also)\b/i;

// -- What the chat did, from its transcript: which acts of its own were work of the plan, and since when.

const WORK_LINE = /^[ \t*_`#-]*(Claim|Running|Done|Merged|Mission|Held|Stalled|Need|Blocked|Idle):[*_`]*[ \t]+(\S+)(?:[ \t]+(\S+))?(.*)$/gim;
/** The room a call is about: its server and the room it names. The number of a line counts in its room only. */
const roomOf = (call) => `${call.name.replace(/__(?:post_message|read_chat)$/, '')} ${lower(call.input?.room).trim()}`;
const AT_WORK = new Set(['Claim', 'Running', 'Done', 'Merged', 'Mission']), FINISHED = new Set(['Done', 'Merged', 'Mission']);
const POSTS = /^mcp__.+__post_message$/, READS = /^mcp__.+__read_chat$/, SHELL = /^(?:Bash|PowerShell)$/, EDITS = /^(?:Edit|MultiEdit)$/, ASKS_TOOL = /^Ask(?:User)?Question$/;
const bare = (s) => String(s ?? '').replace(/[*_`.,;:]+$/, '');
/** The jobs whose line an edit of the plan sets to a status it did not have in the text replaced: [[id, status]]. */
function statusMoves(before, after) {
  const was = planLines(before), out = [];
  for (const j of planLines(after).values()) if (['in progress', 'done'].includes(j.status) && was.get(j.id)?.status !== j.status) out.push([j.id, j.status]);
  return out;
}
/** The jobs whose line an edit of the plan takes back from done. */
const undone = (before, after) => { const now = planLines(after); return [...planLines(before).values()].filter((j) => j.status === 'done' && now.has(j.id) && now.get(j.id).status !== 'done').map((j) => j.id); };
const statusOf = (s, w) => (String(s ?? '').match(new RegExp(`\\bstatus:? ${w}\\b`, 'gi')) || []).length;
/** What git answers to a commit it made, "[branch 1a2b3c4] subject", where the subject begins with a job's name or has it as its scope. */
const COMMITTED = /^\[[^\]\n]*[^\]\n\s]+ (?:\(root-commit\) )?[0-9a-f]{7,40}\] (?:\w+\(([\w.-]+)\)!?:|\[([\w.-]+)\]:?|(?:job )?([\w.-]+?)(?::| part \w+:)) /gim;
/** The jobs that the commits of a shell call name, when each was made in this project (`here`) from the folder `cwd`. */
function committed(command, answer, { cwd = '', here = () => false }) {
  const words = (s) => (s.match(/(?:[^\s"']|"(?:[^"\\]|\\.)*"|'[^']*')+/g) ?? []).map((w) => w.replace(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g, (m, a, b) => a ?? b));
  const to = (from, path) => (!path || /[$`~*?%]|^-$/.test(path) ? '' : /^(?:[A-Za-z]:|[\\/])/.test(path) ? path : from && `${from}/${path}`);
  let dir = cwd, made = 0;
  if (/\bGIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE)\b/i.test(command)) return [];
  for (const part of command.match(/(?:[^"'\n;&|()]|"(?:[^"\\]|\\.)*"|'[^']*')+/g) ?? []) {
    const w = words(part);
    while (/^\w+=/.test(w[0] ?? '')) w.shift();
    if (/^(?:cd|pushd|chdir|sl|Set-Location)$/i.test(w[0])) { dir = to(dir, w.slice(1).find((x) => !x.startsWith('-'))); continue; }
    if (/^popd$/i.test(w[0])) { dir = ''; continue; }
    if (!/^git(?:\.exe)?$/i.test(w[0] ?? '')) continue;
    let at = dir, i = 1;
    for (; /^-/.test(w[i] ?? ''); i++) { if (w[i] === '-C') at = to(at, w[++i]); else if (w[i] === '-c') i++; else if (/^--(?:git-dir|work-tree|namespace|super-prefix)/.test(w[i])) at = ''; }
    if (w[i] !== 'commit') continue;
    if (!at || !here(at) || w.slice(i).some((x) => /^--(?:dry-run|porcelain|short|long)$/.test(x))) return [];
    made++;
  }
  return made ? String(answer ?? '').split('\n').flatMap((l) => [...l.slice(0, 400).matchAll(COMMITTED)]).map((m) => m[1] ?? m[2] ?? m[3]) : [];
}
/**
 * One finished tool call of the chat → { work, moved, lines, moves }: the plan's work, a job moved on, its worker lines, and
 * what it moved by name, "<job> <how>": a Done: or Merged: line in a plain message, a status in this project's plan, a commit
 * made in it whose subject begins with the job. The same twice in one chat is no move the second time. `back`: jobs an edit of the plan took back from done.
 */
function actOf(name, input, { known, jobFile, plan, answer = '', cwd = '', here = () => true }) {
  const no = { work: false, moved: false, lines: [], moves: [] };
  if (POSTS.test(name)) {
    const lines = [...String(input?.body ?? '').matchAll(WORK_LINE)].map((m) => ({ word: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), job: bare(m[2]), third: bare(m[3]), on: m[1].toLowerCase() === 'need' ? bare(m[2]) : bare(/\bjob (\S+)/i.exec(m[4])?.[1]) }));
    const jobs = lines.filter((l) => known(l.job)), done = jobs.some((l) => FINISHED.has(l.word));
    return { work: jobs.some((l) => AT_WORK.has(l.word)), moved: done, lines, moves: plainRoom(input?.body) ? lines.filter((l) => plan.has(l.job) && (l.word === 'Done' || l.word === 'Merged')).map((l) => `${l.job} ${l.word}`) : [] };
  }
  if (EDITS.test(name)) {
    if (!/(?:^|[\\/])aisle[\\/]PLAN\.md$/i.test(String(input?.file_path ?? ''))) return no;
    const pairs = Array.isArray(input.edits) ? input.edits : [input];
    const more = (w) => pairs.some((p) => statusOf(p?.new_string, w) > statusOf(p?.old_string, w));
    const done = more('done'), mine = here(String(input.file_path).replace(/[\\/]aisle[\\/]PLAN\.md$/i, '')), moves = mine ? pairs.flatMap((p) => statusMoves(p?.old_string, p?.new_string)).filter(([id]) => plan.has(id)) : [];
    return { work: done || more('in progress'), moved: done, lines: [], moves: moves.map((m) => m.join(' ')), back: mine ? pairs.flatMap((p) => undone(p?.old_string, p?.new_string)) : [] };
  }
  if (!SHELL.test(name)) return no;
  const c = String(input?.command ?? '').slice(0, 4000);
  const commit = /\bgit\b[^\n;&|]*\scommit\b/.test(c);
  // A commit is the plan's work in a folder that holds a job, or when its command names one of the plan's.
  const names = commit ? [...new Set(c.split(/[^\w.-]+/).filter((w) => w.length > 2 && /\d/.test(w)).map(bare))].filter((w) => plan.has(w)) : [];
  return { work: /\bjob\.mjs\b[^\n;&|]*\s(?:take|--take)\b/.test(c) || (commit && Boolean(jobFile)) || names.length > 0, moved: commit, lines: [], moves: commit ? committed(c, answer, { cwd, here }).filter((id) => plan.has(id)).map((id) => `${id} commit`) : [] };
}
/**
 * The transcript → what a stop is judged by: { word: { id, at, text, stop, peer } the person's newest word (another chat's,
 * while no person has written) or null; held: an older word of theirs still asks for rest; since and before: the plan's work
 * the chat did after the newest word and before it; mark: the id of the newest act that moved a job; moved: the turn that
 * ends now moved a job of the plan that was not over, for the first time in that way; asks: since its person last wrote it
 * asked them something; odd: 'other' when since then a line in the room was no worker's line and no plain report, or another
 * chat or a timer wrote to it, 'own' when only a line it wrote there was none, else ''; yes: the last thing its person said
 * or did is an order (orderOf) that was given in this project and still stands in the talk, and no line a person wrote in the
 * room since says other; yesAt and yesId: when they last said or did anything, and that prompt's id; beside: that was the
 * sentence with a note of the app beside it ('note') or something else ('more'), else ''; typed: the line where they last
 * typed one of the sentences, whether it counted or not; by: the line of the last order that counted; woken: how often a stop was held here since then; theirs: jobs a
 * person named as not for this chat; taken: jobs another chat's line in the room holds; touched: jobs this chat moved;
 * own: Map job → the chat's newest worker line of it; last: the newest of all; came: that line was a Need: or a Blocked:, and its answer has
 * come: the person wrote after it, or the chat read a newer message in the room that names it; sent: Map job → when it sent
 * it out (a Mission: with no answer read since); merged: when it last posted a Merged: or a Mission:; room, machine, entry;
 * asking: the id of a question asked with the app's own form and not answered; queued: how many prompts wait for the turn's
 * end }. Subagents' lines count for nothing. `plan`: planJobs(); `jobFile`: the id .aisle-job names; `usage`: the gate's own
 * rule for a Wall: line that only tells of a usage limit; `here`: whether a folder lies in this project.
 */
export function chatState(transcript, { plan = new Map(), jobFile = '', owners = [], usage, here = () => true } = {}) {
  const s = { word: null, held: false, since: 0, before: 0, mark: '', moved: false, asks: false, odd: '', yes: false, yesAt: 0, yesId: '', beside: '', typed: '', by: '', woken: 0, theirs: new Set(), taken: new Set(), touched: new Set(), own: new Map(), last: null, came: false, sent: new Map(), merged: 0, room: false, machine: '', entry: '', asking: '', queued: 0 };
  const ids = new Map([...plan.keys()].map((id) => [id.toLowerCase(), id])), moves = new Set(), read = new Set(), posted = new Set();
  // `wrote`: the chat's own messages since its person's last, `passed` those a stop was held after; `heard`: how much came
  // before from a person, another chat or a timer, any of which may hold a limit; `over`: jobs that are over; `turn`: those
  // the turn moved on; `id`: the line of the order, `short` when it counts only as the talk's first word.
  let wrote = [], heard = 0, turn = new Set(), id = '', short = false;
  const over = new Set(), clicks = new Set();
  const known = (id) => plan.has(id) || (id !== '' && id === jobFile) || (/^[A-Za-z][\w.-]*\d/.test(id) && JOB_ID.test(id) && id.length <= 40);
  const answered = (text) => { for (const m of String(text ?? '').matchAll(/^[ \t>*_`-]*(?:Done|Merged|Held|Stalled):[*_`]*[ \t]+(\S+)/gim)) s.sent.delete(bare(m[1])); };
  /** Whether a room's messages, as read_chat gives them, answer the line `s.last`: a newer one, not the chat's own, that names its job or its number. */
  const answers = (text) => {
    let theirs = false;
    for (const l of String(text ?? '').split(/\r?\n/)) {
      const h = HEADER_LINE.exec(l);
      if (h) theirs = Number(h[1]) > s.last.seq && !/\[you\]/.test(h[4] ?? '');
      else if (theirs && l.split(/[^\w.#-]+/).some((w) => bare(w) === s.last.on || bare(w) === `#${s.last.seq}`)) return true;
    }
    return false;
  };
  /** The plan's jobs a line names, each with its place: [[index, id]]. */
  const named = (line) => {
    const out = [...line.matchAll(/[A-Za-z0-9][\w.-]*/g)].map((m) => [m.index, ids.get(bare(m[0]).replace(/-+$/, '').toLowerCase())]);
    for (const m of line.matchAll(RUN_OF)) for (const [low, id] of ids) { const k = /^([a-z]+)(\d+)/.exec(low); if (k && k[1] === lower(m[1]) && Number(k[2]) >= Number(m[2]) && Number(k[2]) <= Number(m[3])) out.push([m.index, id]); }
    return out.filter(([, id]) => id);
  };
  /** The jobs a person's words name: for this chat when the sentence orders them or puts them first, and else not for it. */
  const names = (text) => {
    for (const line of plain(text).split(/[.!?;\n]+(?:\s|$)|\n/)) {
      for (const [at, id] of named(line)) {
        if (!/\d/.test(id) && !/\bjob $/i.test(line.slice(0, at))) continue;
        if (KEEPS.test(line)) s.theirs.add(id);
        else if (BEFORE_ID.test(line.slice(0, at)) || COMES_FIRST.test(line)) s.theirs.delete(id);
        else if (!s.own.has(id)) s.theirs.add(id); // named with no order: somebody else's, for all this file knows
      }
    }
  };
  /** A room's messages, as read_chat gives them: what its people say of the jobs; and a line a person wrote there ends an order given before it. */
  const hear = (text, room) => {
    let m = null;
    const end = () => {
      if (!m || m.me) return;
      const said = m.body.join('\n');
      // What is no worker's line and no plain report may ask, hold or forbid something, whoever wrote it.
      if (!plainRoom(said) && !(m.user && orderOf(said) === 'always')) s.odd = 'other';
      if (m.agent) {
        // A job another chat's line names is that chat's or over, unless it gives it back or calls it the next.
        for (const l of m.body) for (const [, job] of named(l)) if (/^[ \t*_#-]*(?:held|stalled):/i.test(l)) s.taken.delete(job); else if (!/\bnext\b/i.test(l)) s.taken.add(job);
        return;
      }
      if (read.has(m.head)) return;
      read.add(m.head);
      names(said);
      heard++;
      // Older than the order: written ten minutes before it, for the room's clock is another than this one.
      const older = Number.isFinite(m.at) && m.at + 60e3 + STILL.clockMinutes * 60e3 < s.yesAt;
      if (!older && !(m.user && orderOf(said) === 'always')) s.yes = false;
    };
    for (const l of String(text ?? '').split(/\r?\n/)) {
      const h = HEADER_LINE.exec(l);
      if (h) { end(); m = { head: l, me: posted.has(`${room}#${Number(h[1])}`), user: h[4] === ' [your user]', agent: h[4] === ' [you]' || (!h[4] && / \(agent\)/.test(h[2])), at: Date.parse(h[5].replace(' ', 'T').replace('Z', ':00Z')), body: [] }; } else if (m && l.startsWith('>')) m.body.push(l.replace(/^> ?/, ''));
      else if (/^(?:>|#\d)/.test(l)) s.odd = 'other'; // a message in a form not known here
    }
    end();
  };
  /** The answer to the chat's Need: or Blocked: line is here: a job it needed something for is its own again. */
  const came = () => { s.came = true; if (s.last.word === 'Need') s.own.set(s.last.job, 'Claim'); };
  const waits = () => s.last && !s.came && (s.last.word === 'Need' || s.last.word === 'Blocked');
  const calls = new Map();
  let n = 0;
  /** Its person said or did something, `text` when it was a message and nothing beside it: the order, or the end of one. */
  const theyDid = (e, text) => {
    const order = !plainly(e) || (e.cwd && !here(String(e.cwd))) ? '' : orderOf(text); // in another project it means that one's plan
    heard = e.type === 'user' && !e.origin && (CLEARED.test(text) || (heard === 0 && text.trim() === NO_ANSWER)) ? 0 : heard + 1;
    s.yes = order === 'always' || (order === 'first' && heard === 1);
    short = order === 'first';
    id = String(e.uuid ?? '');
    s.yesAt = ms(e.timestamp);
    s.yesId = String(e.promptId ?? '');
    const texts = plainly(e) ? textsOf(e) : [], sentence = (x) => orderOf(noReminders(x)), counts = (x) => sentence(x) === 'always' || (sentence(x) === 'first' && heard === 1);
    const all = texts.join('\n');
    s.beside = orderOf(text) !== '' || !texts.some(counts) ? '' : all.includes('<system-reminder>') && counts(all) ? 'note' : 'more';
    if (texts.some((x) => sentence(x) !== '')) s.typed = id || s.yesId || `line ${n}`;
    if (s.yes) { s.by = s.typed; s.woken = 0; }
    s.odd = '';
    wrote = [];
  };
  const lines = readJsonl(transcript);
  for (const e of lines) {
    n++;
    if (!e || typeof e !== 'object' || e.type === UNREAD.type || SPOKEN(e)) { theyDid({}, ''); continue; }
    if (e.isSidechain === true) continue;
    if (e.entrypoint) s.entry = String(e.entrypoint);
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'assistant') {
      if (e.message?.model !== '<synthetic>') heard ||= 1; // whoever wrote before it is not in the record any more
      if (e.isApiErrorMessage !== true && content.some((b) => b?.type === 'text')) wrote.push({ text: textOf(content) });
      for (const b of content) {
        if (b?.type !== 'tool_use' || !b.id) continue;
        if (CLICKS.test(b.name)) clicks.add(b.id);
        if (ASKS_TOOL.test(b.name)) s.asking = b.id;
        else if (POSTS.test(b.name) || READS.test(b.name) || EDITS.test(b.name) || SHELL.test(b.name)) calls.set(b.id, { ...b, cwd: e.cwd });
      }
      continue;
    }
    const mine = theirMessage(e, clicks), who = writer(e);
    if (mine !== null) theyDid(e, mine);
    else if ((e.type === 'user' || e.attachment?.type === 'queued_command') && (who === 'peer' || [e.origin?.kind, e.attachment?.origin?.kind, e.isMeta === true ? e.turnOrigin : ''].some((x) => lower(x) === 'scheduled'))) { heard++; s.odd = 'other'; } // another chat's words, or a timer's
    else if (e.isCompactSummary === true || e.forkedFrom) heard++;
    if (e.type === 'queue-operation') {
      s.queued = e.operation === 'enqueue' ? s.queued + 1 : e.operation === 'popAll' ? 0 : Math.max(0, s.queued - 1);
      if (e.operation === 'popAll' || (e.operation === 'remove' && !WENT_IN.test(e.reason))) theyDid(e, '');
      continue;
    }
    if (e.type !== 'user' && e.type !== 'attachment') continue;
    const results = content.some((b) => b?.type === 'tool_result'), first = results ? '' : typeof e.message?.content === 'string' ? e.message.content : textOf(content);
    if (results) heard ||= 1;
    // A turn begins with what a person, another chat or a program sent, and with the words of a held stop; not with a tool's
    // answer, a skill's own text or a summary.
    if (e.type === 'user' && !results && e.isCompactSummary !== true && (e.isMeta !== true || e.turnOrigin || /^\s*Stop hook feedback/i.test(first))) {
      // A stop held here was looked at before it was held. A turn a program begins answers no question of the turn before it.
      if (e.isMeta === true && OWN_HOLD.test(first)) { for (const t of wrote) t.passed = true; if (OWN_WAKE.test(first)) s.woken++; }
      turn = new Set();
    }
    const said = personSays(e);
    if (said && !said.peer && !said.stop) names(said.text);
    if (said && (!said.peer || !s.word || s.word.peer)) {
      s.before += s.since;
      if (said.stop) s.held = true;
      else if (asksRest(said.text)) s.held ||= restStays(said.text);
      else if (!said.peer && (s.yes || ordersWork(said.text, { plan, before: s.before > 0 }))) s.held = false;
      s.word = { id: String(e.uuid ?? e.promptId ?? `line ${n}`), at: ms(e.timestamp), text: said.text, stop: said.stop === true, peer: said.peer === true };
      s.since = 0;
      s.asking = '';
      if (waits() && !said.stop && !said.peer && !asksRest(said.text) && !asksBack(said.text)) came();
    }
    if (typeof e.message?.content === 'string' && s.sent.size) answered(e.message.content);
    for (const b of content) {
      if (b?.type !== 'tool_result') { if (s.sent.size) answered(b?.text); continue; }
      const call = calls.get(b.tool_use_id);
      if (!call) { if (s.sent.size) answered(textOf(b.content)); if (b.tool_use_id === s.asking && b.is_error !== true) s.asking = ''; continue; }
      calls.delete(b.tool_use_id);
      if (READS.test(call.name)) {
        const text = textOf(b.content);
        // A read whose answer the app cut away or put elsewhere may hold a word of the person's: a doubt.
        if (b.is_error !== true && /<persisted-output>|exceeds maximum allowed tokens|\[truncated/i.test(text)) s.yes = false;
        hear(text, roomOf(call));
        if (s.sent.size) answered(text);
        if (waits() && answers(text)) came();
        continue;
      }
      const seq = POSTS.test(call.name) ? Number(/Posted as #(\d+)/.exec(textOf(b.content))?.[1] ?? NaN) : 0;
      if (b.is_error === true || Number.isNaN(seq)) continue;
      const act = actOf(call.name, call.input, { known, jobFile, plan, answer: textOf(b.content), cwd: String(call.cwd ?? ''), here });
      if (POSTS.test(call.name)) {
        s.room = true;
        posted.add(`${roomOf(call)}#${seq}`);
        if (!plainRoom(call.input?.body)) s.odd ||= 'own';
      }
      for (const l of act.lines) {
        s.own.set(l.job, l.word);
        s.last = { ...l, seq };
        s.came = false;
        if (l.word === 'Mission') s.sent.set(l.job, ms(e.timestamp)); else s.sent.delete(l.job);
        if (l.word === 'Mission' || l.word === 'Merged') s.merged = Math.max(s.merged, ms(e.timestamp));
        const pc = l.word === 'Idle' ? l.job : l.word === 'Claim' || l.word === 'Running' ? l.third : '';
        if (/^[a-z0-9][a-z0-9._-]{0,31}$/i.test(pc)) s.machine = pc.toLowerCase();
      }
      if (act.work) s.since++;
      if (act.moved) s.mark = String(b.tool_use_id);
      // Each thing moves a job once, and a job that is over moves no more, by whatever word.
      for (const m of act.moves) {
        const job = m.split(' ')[0];
        s.touched.add(job);
        if (!over.has(job) && !moves.has(m)) { moves.add(m); turn.add(job); }
        if (/ (?:done|merged)$/i.test(m)) over.add(job);
      }
      for (const job of act.back ?? []) { turn.delete(job); over.delete(job); }
    }
  }
  s.moved = turn.size > 0;
  s.asks = wrote.slice(-2000).some((t) => !t.passed && asksOnTheWay(t.text, owners, usage));
  // An order counts while it stands in the talk, and the short one while nothing stood before it.
  if (s.yes) { const way = onTheWay(lines, id); s.yes = id !== '' && way.on && (!short || way.whole); }
  return s;
}

// -- Whether the chat waits for a person's answer. Its last words are read for that alone, and only their end.

const ASKS_WORK = /\bwhat(?:'s| is| should| shall| can| do| would)?\b[^?\n]{0,50}\b(?:next|help|work on|do now)\b|\bhow can (?:i|we|it|pc ?\d+) help\b|\b(?:any|which|another|a new)\b[^?\n]{0,20}\b(?:jobs?|work|missions?|tasks?)\b|\banything (?:else )?(?:for|to do)\b|\b(?:shall|should|may|can|want me to|do you want me to)\b[^?\n]{0,12}\b(?:go on|continue|proceed|keep going)\b|\b(?:take|start|pick up|begin)\b[^?\n]{0,20}\b(?:next|another|new)\b/i;
/** A step or a word that is the reader's: a chat's last words are read by its person. */
const YOUR_WORD = /\byour (?:go|go-ahead|yes|ok|okay|say|answer|word|approval|decision|choice|option|pick|call|turn|step|look|eyes|review|click|reply|confirmation|permission|consent|sign-?in|password|hands)\b|\b(?:is|are|it's|that's) yours\b|\bwait(?:s|ing)? (?:for|on) you\b(?!:)|\b(?:i|we)(?:'m| am|'re| are)?(?: \w+)? wait(?:ing)? (?:for|on) you\b|\bonly you can\b|\buntil you\b|\bneeds?\b(?! (?:no|nothing)\b)[^.!?\n]{0,30}\b(?:you|your|his|her) \w|\byou (?:must|(?:need|have) to)\b|\b(?:tell me|let me know) (?:which|whether|when|what|how)\b/i;
/** Somebody who is spoken of: chats and computers are "it", so he, she and "his look" are a person, and a person is not the one who hands out jobs here. */
const THEIR_WORD = /\b(?:he|him|she)\b|\b(?:his|her) (?=\p{L})|\b(?:is|are|it's|that's) (?:his|hers)\b|\bhuman\b|\b(?:a|the|one|another|my) (?:own )?person\b|\bmy (?:own )?user\b|\b(?:somebody|someone|the owner|the user) (?:signs?|must|needs? to|has to|decides?|says|answers?|approves?|confirms?)\b/iu;
/** What only hands do: a sign-in, a key taken back, a button by its name; and a request, when it is not one for work. */
const BY_HAND = /\bauth login\b|(?:^|[.:;,!\n(*]\s*|\b(?:[Tt]hen|[Aa]nd|[Oo]r|[Pp]lease|[Hh]im|[Hh]er) )(?:\d+[.)] )?(?:[Rr]evoke\b|(?:[Ss]ign|[Ll]og) (?:in|out) (?:to|at|as|with|of|there|again)\b|[Aa]pprove (?=\S*\d|it|this|the)|(?:[Pp]ress|[Cc]lick|[Tt]ap|[Cc]hoose) (?:on )?["'“]?\p{Lu})/u;
const PLEASE = /[^.!?\n]*\bplease\b[^.!?\n]*/gi;
/** What such a line says when it asks for nothing, and what it says when all it waits for is work, which the plan has. */
const FOR_NOTHING = /^[*_ \t]*(?:none|nothing|no one|nobody|no|n\/a|[-–—])(?![\p{L}\p{N}])/iu;
const FOR_WORK = /^[*_ \t]*(?:for )?(?:(?:a|an|the|my|more|new|any|another|some|next|free|ready) )*(?:missions?|jobs?|work|tasks?|instructions?|orders?)\b(?! \w*\d)/i;
/** A line for its person: "Need:", "Wall:", "Waiting:", "From you:", and what for. */
const asksInALine = (t, usage = () => false) => [...t.matchAll(/^[^\p{L}\p{N}\n]*(Need|Wall|Waiting(?: (?:for|on) \w+)?|From you)[*_]*:[*_]*[ \t]*(\S.*)$/gimu)].some((m) => !FOR_NOTHING.test(m[2]) && !(/^wall$/i.test(m[1]) && usage(m[2])) && !(/^waiting/i.test(m[1]) && FOR_WORK.test(m[2])));
/** Words that speak to the chat's person, or of what somebody has to do first. */
const SPEAKS_TO = /\b(?:you|yours?|yourself|please|let me know|tell me|unless|until|object|hears? from|say (?:the|a) word|sign(?:s|ed)?[- ]?in|log(?:s|ged)?[- ]?in|password|approv\w*|permission|decid\w*|decision|wait\w* (?:for|on|until|till))\b/i;
/** Whether a message written on the way may ask its person for something: it is one more message to read, so a doubt is enough. */
const asksOnTheWay = (text, owners, usage) => /[?？؟]/.test(plain(text)) || SPEAKS_TO.test(plain(text).replace(/\bfrom you:?\s+(?:nothing|none)\b/gi, ' ')) || asksPerson(text, { owners, usage });
/**
 * Whether a chat's last message waits for a person: a line `Need:`, `Wall:`, `Waiting:` or `From you:` that names something, a question at
 * its end, or, near its end, a person who has something to do or say: the reader ("your yes", "is yours"), an owner of the
 * plan by name (`owners`), somebody spoken of, or a step only hands do. A question or a line that asks only for work waits
 * for nobody: what is next is in the plan. `usage(step)` says that a Wall: line is only a usage limit, no wall (ub1).
 */
export function asksPerson(message, { owners = [], usage = () => false } = {}) {
  const t = plain(message);
  if (asksInALine(t, usage)) return true;
  const end = t.trim().slice(-900);
  for (const q of end.replace(/["“][^"”\n]{0,200}["”]/g, ' x ').match(/[^.!?？؟\n]*[?？؟]/g) || []) if (/[\p{L}\p{N}]/u.test(q) && !ASKS_WORK.test(q)) return true;
  if (YOUR_WORD.test(end) || THEIR_WORD.test(end) || BY_HAND.test(end) || (end.match(PLEASE) || []).some((x) => !ASKS_WORK.test(x))) return true;
  return owners.some((o) => new RegExp(`(?<!\\p{L})${o}(?!\\p{L})`, 'u').test(end));
}

// -- The stop itself.

/** A monitor only watches, and is no work of the chat's own that would wake it at its end. */
const WATCHES = /^monitor/i;
/** The Stop hook's input → 'agent' or 'shell' when something of the chat's own still runs, else ''. */
export function runsOwn(event) {
  const on = (Array.isArray(event?.background_tasks) ? event.background_tasks : [])
    .filter((t) => ['running', 'pending', 'started', 'queued'].includes(lower(t?.status ?? 'running')) && !WATCHES.test(lower(t?.type)));
  return on.some((t) => !/^shell/i.test(lower(t?.type))) ? 'agent' : on.length ? 'shell' : '';
}
const HOUR = 3600e3;
/** A job id or a machine word as a hook's sentence may hold it: a name, never words of the plan. */
const nameOf = (s) => String(s ?? '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40);

/**
 * A stop → what it brings, { act, why, job, note, rec }: act 'quiet' (with a `job`: that one is ready, and the person may be
 * told why the chat rests), 'wake' (hold it and name `job`) or 'say' (one line to the person, the stop passes); why, one
 * word; note: whether the chat now stands still and is written down; rec: the
 * counters of its record. Pure.
 *   chat     chatState()'s answer;  plan: planJobs(), or null when the plan can't be read;
 *   event    the Stop hook's input;  timer: a timer of the chat's own is due soon;
 *   kept     the keep rule's word on this stop ('' with no known goal; 'chat cap': GATE.md line 28's, which stands here
 *            too), goal: that goal's job;
 *   limit    the person's newest signed word rests the chat: 'typed' or 'room', where they signed it, or '';
 *   rec      the chat's record from its last stop, or null;  prompted: a prompt came since (the hook saw it): without one no
 *            person wrote, whatever a line of the transcript looks like, and the counters stand;
 *   tell     hold no stop, only write down that the chat stands still (`go on: tell`);  torn: the same for this one stop,
 *            the chat's record is there and can't be read, so that nobody knows how often it was held and by what limit;
 *   ready(own, begun)  the ready jobs, best first, `own` being the ones it holds, `begun` as readyJobs has it;  given(id):
 *            whether it was named to a chat, this one too;  give(id): takes it for this chat, false when another chat has it.
 */
export function stillStop({ chat, plan = null, event = {}, timer = false, kept = '', goal = '', limit = false, rec = null, prompted = true, tell = false, torn = false, owners = [], usage, ready = () => [], given = () => false, give = () => true, now = Date.now() }) {
  let r = null;
  const quiet = (why, note = false, job = '') => ({ act: 'quiet', why, job: job || '', note, rec: r });
  if (!chat?.word) return quiet('nobody wrote');
  if (/^sdk/i.test(chat.entry)) return quiet('a script\'s run');
  if (!plan?.size) return quiet('no plan');
  // Its own running work comes before any words: what its person types meanwhile ("How is it going?") ends nothing.
  const runs = runsOwn(event);
  if (runs === 'agent' || kept === 'waiting' || timer) return quiet('its own work runs');
  const out = runs === 'shell' ? 'runs' : [...chat.sent.values()].some((t) => Math.abs(now - t) < STILL.givenHours * HOUR) ? 'sent' : '';
  // The count goes from order to order: nothing else a line of the transcript says sets it back.
  const by = chat.by ?? '', same = Boolean(rec) && (!prompted || (rec.by === undefined ? rec.word === chat.word.id : rec.by === by));
  r = { word: chat.word.id, by, mark: chat.mark, wakes: Math.max(same ? Number(rec.wakes) || 0 : 0, chat.woken ?? 0), line: same && rec.line === true, named: same && Array.isArray(rec.named) ? rec.named : [], not: [...chat.theirs].slice(-50) };
  const own = [...chat.own].filter(([id, w]) => (w === 'Claim' || w === 'Running') && id !== goal).map(([id]) => id);
  const free = (list) => list.filter((id) => id !== goal && !chat.theirs.has(id) && !['Done', 'Merged', 'Mission', 'Held', 'Stalled', 'Need', 'Blocked'].includes(chat.own.get(id)));
  const waits = () => kept === 'wall' || Boolean(chat.asking) || (!chat.came && ['Need', 'Blocked'].includes(chat.last?.word)) || asksPerson(event.last_assistant_message, { owners, usage });
  /** The job its person is told of as ready: one in nobody's hands, as far as is known here, and none this chat began itself. */
  const open = () => free(ready([], false)).find((id) => !chat.own.has(id) && !chat.touched?.has(id) && !chat.taken.has(id) && !given(id)) ?? '';
  /** A rest on something its person wrote before, told of with the job that is ready, when no answer is what it waits for. */
  const before = (why) => quiet(why, true, out || tell || torn || waits() ? '' : open());
  if (chat.word.stop || limit || asksRest(chat.word.text)) {
    // A limit read in a brief is a doubtful one: the chat rests on it, and the others are told, so none stands still unseen.
    if (!chat.word.stop && limit !== 'room' && !chat.word.peer && chat.word.text.length > STILL.brief) return chat.since > 0 ? before('asked before') : quiet('asked before');
    return quiet('asked to rest', chat.word.peer && !limit && chat.since > 0);
  }
  if (chat.queued > 0) return quiet('a prompt waits', chat.since > 0 || chat.before > 0); // told of only if it never starts
  if (lower(event.permission_mode) === 'plan') return quiet('plan mode');
  if (kept === 'stand aside' || kept === 'error' || kept === 'limit') return quiet(kept);
  if (!chat.since && !chat.came && !chat.yes && (chat.word.peer || !ordersWork(chat.word.text, { plan, before: chat.before > 0 }))) return quiet(out || 'answered', chat.before > 0);
  if (chat.held || (!chat.yes && !chat.word.peer && mayRest(chat.word.text) && !ordersWork(chat.word.text, { plan, before: true }))) return before(out || 'asked before');
  if (out) return quiet(out, true);
  if (waits()) return quiet('answer', true);
  if (kept === 'chat cap' || (kept === 'cap' && chat.own.get(goal) !== 'Done')) return quiet('capped', true);
  if (kept === 'cap') r.wakes = Math.max(r.wakes, STILL.wakes - 1); // the keep rule held it already: one wake is left
  if (!free(ready(own, true)).length) return quiet('none ready', true);
  if (tell) return quiet('a job is ready', true);
  if (torn) return quiet('its record is torn', true); // whether it said so before is not known either
  // From here on an order is needed, and a turn that did its work. What is missing or in doubt rests the chat, and it is told of.
  if (!chat.yes) return quiet({ note: 'a note beside it', more: 'more beside it' }[chat.beside] ?? 'no order', true, open());
  if (chat.odd) return quiet(chat.odd === 'own' ? 'its own line' : 'the room may ask', true, open());
  if (!chat.moved) return quiet('no job moved', true, open());
  if (chat.asks) return quiet('its words may ask', true, open());
  if (!plainEnd(event.last_assistant_message, { usage })) return quiet('no plain report', true, open());
  const jobs = free(ready(own, false)).filter((id) => own.includes(id) || !chat.taken.has(id));
  if (!jobs.length) return quiet('none free', true);
  if (r.wakes >= STILL.wakes) return r.line ? quiet('told', true) : { act: 'say', why: 'woken often enough', job: open(), note: true, rec: { ...r, line: true } };
  const order = [...jobs.filter((id) => own.includes(id)), ...jobs.filter((id) => !own.includes(id) && !r.named.includes(id)), ...jobs.filter((id) => !own.includes(id) && r.named.includes(id))];
  const job = order.find((id) => own.includes(id) || give(id));
  if (!job) return quiet('all given', true);
  return { act: 'wake', why: 'a job is ready', job, held: own.includes(job), note: false, rec: { ...r, wakes: r.wakes + 1, named: [...new Set([...r.named, job])].slice(-20) } };
}

/**
 * The words of a held stop. They name a job by its id, never by words of the plan, and how to take it so that no other chat
 * gets it too: a claim in the room, or, with no room, the job's line with `agent`, this chat's own name. `last`: no more
 * wakes come after this one, so the room hears of the next stop.
 */
export function wakeWords({ job, machine = 'here', agent = '', room = false, held = false, sends = false, last = false }) {
  const id = nameOf(job), pc = nameOf(machine) || 'here', me = nameOf(agent) || pc;
  const how = held ? 'This chat holds it: go on with it.'
    : room ? `Read the room first; if someone holds it, take the next ready job. ${sends ? 'Send it out with a Mission: line, or post' : 'Post'} "Claim: ${id} ${pc} self"${sends ? ' and do it here' : ', then start'}.`
      : `Read its line first; if it names another agent, take the next ready job. Set it to "agent ${me} | status in progress", then start.`;
  const end = last ? ` This is the last time until your person types the order again${room ? `: when you stop again, post "Idle: ${pc}" in the room first` : ''}.` : '';
  return `AIsle: this chat stopped, and job ${id} of ${PLAN_FILE} is ready. If what your person said speaks against it, say so in one line and stop. ${how}${end} If only an answer can move you, end with a line "Waiting: <for what>" and you are left alone.`;
}
/** What a chat that rests says to the person at its screen, once for each time they typed the order: which job is ready, and what was seen that keeps it from going there. */
export const restWords = ({ job, why }) => `AIsle: this chat rests while job ${nameOf(job)} is ready (${WHY_TOLD[why] ?? why}). To go on, type: ${TYPE_THIS}`;
export const sayWords = ({ job } = {}) => `AIsle: this chat was sent on ${STILL.wakes} times since you last wrote and stands still now${job ? `, while job ${nameOf(job)} is ready` : ''}. To go on, type: ${TYPE_THIS}`;

// -- Told to the others.

/** Why a chat rests, where it helps those who are told: what was seen, and no more than that. */
const WHY_TOLD = Object.freeze({ answer: 'it waits for an answer', answered: 'it answered and went no further', 'asked before': 'something its person wrote may ask it to stop there', 'no order': 'AIsle sees no order that still stands', 'a note beside it': 'your sentence came with a note of the app beside it: type it once more', 'more beside it': 'your sentence came with something beside it, such as a picture or an editor\'s note, and it counts only alone', 'the room may ask': 'a line in the room, from another chat or from a timer may speak against it', 'its own line': 'AIsle does not read what it wrote in the room as a plain report in English', 'no job moved': 'AIsle saw no job of the plan finished in its last turn', 'its words may ask': 'something it wrote in this turn may ask you something', 'no plain report': 'AIsle does not read its last message as a plain report in English', 'its record is torn': 'what AIsle wrote down of it can\'t be read', runs: 'a program it started still runs', sent: 'it waits for a job it sent out', 'a prompt waits': 'a message waits there' });
/** Rests that end by themselves as a rule, so others are told later. */
const ENDS_ITSELF = new Set(['runs', 'sent', 'a prompt waits']);
/**
 * The project's records → the chats to tell of in this prompt, [{ rec, to, minutes, job, text }], at most STILL.told, the
 * longest first: a chat of the same project that stands still for STILL.minutes (STILL.runsMinutes while something it
 * started is out) while a job is ready there. Each is told once to the person (`typed`: the prompt may be theirs) and once
 * to the chat that merges (`merger`), never twice in one chat. `readyOf(rec)`: a job ready in that chat's folder, or ''. A
 * chat in the middle of a turn (`busy`) does not stand still, and a record from a clock ahead of this one tells nothing.
 */
export function toTell(records, { session = '', project = '', merger = '', typed = false, now = Date.now(), readyOf = () => '' } = {}) {
  const out = [];
  const list = records.filter((r) => r && r.session !== session && r.project === project && r.note === true && !(Math.abs(now - r.busy) < STILL.turnHours * HOUR) && Number.isFinite(r.since) && r.since <= now).sort((a, b) => a.since - b.since);
  for (const rec of list) {
    if (out.length >= STILL.told) break;
    const told = rec.told ?? {};
    const to = Array.isArray(told.in) && told.in.includes(session) ? '' : merger === session && !told.merger ? 'merger' : typed && !told.person ? 'person' : '';
    const minutes = Math.floor((now - rec.since) / 60e3);
    if (!to || minutes < (ENDS_ITSELF.has(rec.why) ? STILL.runsMinutes : STILL.minutes)) continue;
    const job = nameOf(readyOf(rec));
    if (!job) continue;
    const long = minutes < 120 ? `${minutes} minutes` : minutes <= 72 * 60 ? `${Math.floor(minutes / 60)} hours` : `${Math.floor(minutes / 1440)} days`;
    const where = String(rec.root ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop()?.replace(/[^\p{L}\p{N} ._-]/gu, '').slice(0, 60) || 'its folder';
    const why = WHY_TOLD[rec.why];
    out.push({ rec, to, minutes, job, text: `the chat in the folder "${where}" has stood still for ${long} while job ${job} is ready${why ? ` (${why})` : ''}` });
  }
  return out;
}
/**
 * Whether the prompt `id` was a program's, by the transcript, which has its origin once the turn runs: a timer's, a
 * notification's, a script's. A chat that was told of to such a prompt was told of to nobody.
 */
export function sentByProgram(transcript, id) {
  for (const e of id ? readJsonl(transcript) : []) if (e?.type === 'user' && e.promptId === id && (e.turnOrigin || e.origin?.kind || e.entrypoint)) return /^sdk/i.test(String(e.entrypoint ?? '')) || (lower(e.origin?.kind) !== 'human' && [e.turnOrigin, e.origin?.kind].map(lower).some((x) => x === 'peer' || PROGRAM_TURNS.has(x)));
  return false;
}
/** Whether a prompt's text may be a person's: not a notification's, nor another chat's message. */
export const mayBeTyped = (prompt) => { const t = String(prompt ?? ''); return t.trim() !== '' && !SENT_BY_PROGRAM.test(t); };

/** The hooks module's reader: text through `$.fs`, null when a file is not there. Never throws. */
export const ioFromHooks = ($) => ({
  text: async (p) => { try { return (await $.fs.exists(p)) ? String(await $.fs.read(p)) : null; } catch { return null; } },
});

/** findGoal and roomLimitRecord are called by keep-hook.mjs, the runner kg4 wired in hooks.json. */
export const KEEP = Object.freeze({ wired: KEEP_WIRED, findGoal, pickGoal, roomLimitRecord, ioFromHooks, projectRoot });
