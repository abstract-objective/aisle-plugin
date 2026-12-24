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
    for (const f of line.slice(m[0].length).split(/\s+\|\s+/).slice(1).map((x) => x.trim())) {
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
// As delivered (GO_ON = 'tell') no stop is held and no chat is sent on. A chat that stops so is written down in the plugin's
// data (never its words), and after STILL.minutes the next prompt in another chat of the project, and the chat that merges
// there, are told of it, once each (toTell). Nobody is told of a chat whose person's newest word asks it to stop or wait,
// nor of one that did no work of the plan at all: a question answered is a question answered. `keep: off` turns it all off,
// `go on: off` only this part.
//
// `go on: on` is not released: it is here for the tests of the half that is to come. With it, at most STILL.wakes times in a
// row the stop is held and names one ready job; then once more for one line in the room, `Idle: <machine>`, or, with no
// room, one line to the person.

/** This part's numbers. */
export const STILL = Object.freeze({
  wakes: 3, // held in a row with no job moving
  most: 12, // held since a job was last finished, however many commits lie between
  minutes: 30, // how long a chat stands still before others are told
  turnHours: 6, // a turn that began and did not end counts as work for so long
  turnMinutes: 5, // a turn this short that moved no job leaves the chat standing still since before it
  runsMinutes: 120, // the same, while a shell of its own runs or a mission it sent is out: a server never ends
  givenHours: 2, // a job named to one chat is named to no other for so long (tools/job.mjs CLAIM_HOURS)
  branchDays: 7, // a job with a branch of its name this young is somebody's (tools/job.mjs next)
  brief: 600, // a person's word longer than this is a brief, where "only" and "wait" may be about something else
  told: 3, // standing chats told of in one prompt, at most
  keepDays: 7, // an older record is taken away once its person was told of it, or when it tells of nothing
  mostDays: 60, // and any record by then: a long holiday drops no chat unsaid
  planMost: 4_000_000, // a longer plan is not read
});
/** The data's folders of this part: a record per chat, one per job named to a chat, and the chat that merges, per project. */
export const STILL_DIR = 'still';
export const GIVEN_DIR = 'given';
export const MERGES_DIR = 'merges';
/** What a computer with no `go on:` line does: 'tell', tell the others of a chat that stands still; 'off', nothing; 'on' (not released), hold the stop too. */
export const GO_ON = 'tell';
/** settings.txt's text → what its last `go on:` line says, or GO_ON. */
export function goOnSwitch(text) {
  let to = GO_ON;
  for (const m of String(text ?? '').matchAll(/^[ \t]*go[ \t]+on[ \t]*:[ \t]*(on|tell|off)[ \t]*\r?$/gim)) to = m[1].toLowerCase();
  return to;
}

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
 * `own`: the jobs the asking chat holds, whose agent may be named. A plan with an unfinished merge in it, too long, or with
 * no such job gives none.
 */
export function readyJobs(text, { now = Date.now(), stage = null, archive = null, own = [] } = {}) {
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
    if (j.twice || j.over || !/^ai$/i.test(f.owner ?? '') || !['', 'not started', 'in progress'].includes(j.status)) continue;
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
/** Turns no person started. Any other origin, one this file does not know too, may be a person's, and counts as theirs. */
const PROGRAM_TURNS = new Set(['scheduled', 'system', 'task_notification', 'task-notification', 'host_synthetic', 'auto_continuation', 'auto-continuation']);
/** The app's own commands: typed by the person, but no word on the work. */
const APP_COMMAND = /^(?:compact|context|model|cost|usage|config|status|statusline|help|doctor|memory|mcp|hooks|permissions|plugins?|reload-plugins|theme|vim|effort|fast|rename|export|copy|goal|login|logout|terminal-setup|ide|agents|bug|release-notes)$/i;
/** How a prompt begins that another program or another chat sent. */
const SENT_BY_PROGRAM = /^\s*(?:<[a-z][a-z-]*[\s>]|Another Claude session\b)/;
/**
 * A line of the transcript → { text, peer } that a person wrote or may have written (`peer`: another chat did, which counts
 * only while no person has written), { text: '', stop: true } when they broke the turn off or refused a step, or null.
 */
function personSays(e) {
  let text, peer = false;
  if (e.type === 'attachment') {
    const a = e.attachment, kind = lower(a?.origin?.kind);
    if (a?.type !== 'queued_command' || a.commandMode !== 'prompt' || PROGRAM_TURNS.has(kind)) return null;
    text = textOf(a.prompt);
    peer = kind === 'peer';
  } else if (e.type === 'user') {
    const turn = lower(e.turnOrigin), kind = lower(e.origin?.kind);
    peer = turn === 'peer' || kind === 'peer';
    if ((e.isMeta === true && !peer) || e.isCompactSummary === true || PROGRAM_TURNS.has(turn) || PROGRAM_TURNS.has(kind)) return null;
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
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ').trim();
  if (/^\[Request interrupted by user/i.test(text)) return { text: '', stop: true, peer: false };
  const cmd = /<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/i.exec(text);
  if (cmd) return APP_COMMAND.test(cmd[1]) ? null : { text: `/${cmd[1]} ${(ARGS.exec(text)?.[1] ?? '').trim()}`.trim(), peer };
  return !text || TASK_NOTE.test(text) || /^(?:<(?:local-command|bash)-|\w+ hook (?:feedback|blocking error)\b)/i.test(text) ? null : { text, peer };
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
  String.raw`\b(?:halt|enough for (?:now|today)|that's enough|no more (?:jobs?|work)|leave (?:the rest|it there)|before the rest|not now|stand by|stay (?:quiet|idle|put)|hold off|take a break|nothing (?:else|more)|(?:do not|don't|dont) (?:(?:go on|start|take|begin|work on|continue)|do\b[^.!?\n]{0,20}\b(?:anything|any|another|other|more|new|next|else)))\b`,
  String.raw`\b(?:only|just) (?:do |the |a |one )*(?:this|that|it|one|first|part|step|job|answer|tell|explain|look|read|check|question|[a-z]{1,8}\d+[a-z0-9]*)\b`,
  String.raw`\b(?:this|that|one|it|first|parts?(?: \w+)?|steps?(?: \w+)?|[a-z]{1,8}\d+[a-z0-9]*) only\b`,
].join('|'), 'i');
/** Words that may end the work or put it off: the chat rests on them too, but others are told, so a word misread loses no chat. */
const MAY_REST = /\b(?:done for (?:now|today|the day)|that(?:'s| is|'ll be| will be) it|that(?:'ll| will) (?:do|be all)|we(?:'re| are) done|call it a day|good ?night|leave (?:it|that|this)|not yet|no new|cancel|abort|quit|freeze|enough|later|tomorrow|tonight|until (?:i|we|you)|check with me|come back to me|ask me|before (?:you|we|i)|after (?:this|that|which) (?:we|i|you)|when i|(?:i|we)(?:'ll| will| want to| need to| must)? (?:first|look|see|check|review|decide|think|talk)|let(?:'s| us| me))\b/i;
/** The commonest such words of some other languages, and any letter that is not Latin: what is not read here may ask for rest too. */
const MAY_REST_ELSEWHERE = /(?<!\p{L})(?:stopp|warte[nt]?|nur|aufhören|später|morgen|arr[êe]te[rz]?|attend(?:s|ez|re)|seulement|juste|demain|plus tard|para|detente|espera|s[oó]lo|mañana|luego|pare|espere|somente|apenas|amanhã|depois|fermati|aspetta|domani|alleen|wacht|straks|tylko|czekaj|bekle|dur|sadece)(?!\p{L})|(?=\p{L})\P{sc=Latin}/iu;
export const mayRest = (text) => MAY_REST.test(plain(text)) || MAY_REST_ELSEWHERE.test(plain(text));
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

// -- What the chat did, from its transcript: which acts of its own were work of the plan, and since when.

const WORK_LINE = /^[ \t*_`#-]*(Claim|Running|Done|Merged|Mission|Held|Stalled|Need|Blocked|Idle):[*_`]*[ \t]+(\S+)(?:[ \t]+(\S+))?(.*)$/gim;
const AT_WORK = new Set(['Claim', 'Running', 'Done', 'Merged', 'Mission']), FINISHED = new Set(['Done', 'Merged', 'Mission']);
const POSTS = /^mcp__.+__post_message$/, READS = /^mcp__.+__read_chat$/, SHELL = /^(?:Bash|PowerShell)$/, EDITS = /^(?:Edit|MultiEdit)$/, ASKS_TOOL = /^Ask(?:User)?Question$/;
const bare = (s) => String(s ?? '').replace(/[*_`.,;:]+$/, '');
const statusOf = (s, w) => (String(s ?? '').match(new RegExp(`\\bstatus:? ${w}\\b`, 'gi')) || []).length;
/** One finished tool call of the chat → { work, moved, done, lines }: the plan's work, a job moved on, one finished, its worker lines. */
function actOf(name, input, { known, jobFile, plan }) {
  const no = { work: false, moved: false, done: false, lines: [] };
  if (POSTS.test(name)) {
    const lines = [...String(input?.body ?? '').matchAll(WORK_LINE)].map((m) => ({ word: m[1][0].toUpperCase() + m[1].slice(1).toLowerCase(), job: bare(m[2]), third: bare(m[3]), on: m[1].toLowerCase() === 'need' ? bare(m[2]) : bare(/\bjob (\S+)/i.exec(m[4])?.[1]) }));
    const jobs = lines.filter((l) => known(l.job)), done = jobs.some((l) => FINISHED.has(l.word));
    return { work: jobs.some((l) => AT_WORK.has(l.word)), moved: done, done, lines };
  }
  if (EDITS.test(name)) {
    if (!/(?:^|[\\/])aisle[\\/]PLAN\.md$/i.test(String(input?.file_path ?? ''))) return no;
    const pairs = Array.isArray(input.edits) ? input.edits : [input];
    const more = (w) => pairs.some((p) => statusOf(p?.new_string, w) > statusOf(p?.old_string, w));
    const done = more('done');
    return { work: done || more('in progress'), moved: done, done, lines: [] };
  }
  if (!SHELL.test(name)) return no;
  const c = String(input?.command ?? '').slice(0, 4000);
  const commit = /\bgit\b[^\n;&|]*\scommit\b/.test(c);
  // A commit is the plan's work in a folder that holds a job, or when its command names one of the plan's.
  const named = commit && c.split(/[^\w.-]+/).some((w) => w.length > 2 && /\d/.test(w) && plan.has(bare(w)));
  return { work: /\bjob\.mjs\b[^\n;&|]*\s(?:take|--take)\b/.test(c) || (commit && Boolean(jobFile)) || named, moved: commit, done: false, lines: [] };
}
/**
 * The transcript → what a stop is judged by: { word: { id, at, text, stop, peer } the person's newest word (another chat's,
 * while no person has written) or null; held: an older word of theirs still asks for rest; since and before: the plan's work
 * the chat did after the newest word and before it; mark and done: the ids of the newest act that moved a job and that
 * finished one; own: Map job → the chat's newest worker line of it; last: the newest of all; came: that line was a Need: or a
 * Blocked:, and its answer has come: the person wrote after it, or the chat read a newer message in the room that names it; sent: Map job → when it sent it
 * out (a Mission: with no answer read since); merged: when it last posted a Merged: or a Mission:; room, machine, entry;
 * asking: the id of a question asked with the app's own form and not answered; queued: how many prompts wait for the turn's end }. Subagents' lines count for nothing. `plan`:
 * planJobs(); `jobFile`: the id .aisle-job names.
 */
export function chatState(transcript, { plan = new Map(), jobFile = '' } = {}) {
  const s = { word: null, held: false, since: 0, before: 0, mark: '', done: '', own: new Map(), last: null, came: false, sent: new Map(), merged: 0, room: false, machine: '', entry: '', asking: '', queued: 0 };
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
  const waits = () => s.last && !s.came && (s.last.word === 'Need' || s.last.word === 'Blocked');
  const calls = new Map();
  let n = 0;
  for (const e of readJsonl(transcript)) {
    n++;
    if (!e || typeof e !== 'object' || e.isSidechain === true) continue;
    if (e.entrypoint) s.entry = String(e.entrypoint);
    const content = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === 'assistant') {
      for (const b of content) {
        if (b?.type !== 'tool_use' || !b.id) continue;
        if (ASKS_TOOL.test(b.name)) s.asking = b.id;
        else if (POSTS.test(b.name) || READS.test(b.name) || EDITS.test(b.name) || SHELL.test(b.name)) calls.set(b.id, b);
      }
      continue;
    }
    if (e.type === 'queue-operation') { s.queued = e.operation === 'enqueue' ? s.queued + 1 : e.operation === 'popAll' ? 0 : Math.max(0, s.queued - 1); continue; }
    if (e.type !== 'user' && e.type !== 'attachment') continue;
    const said = personSays(e);
    if (said && (!said.peer || !s.word || s.word.peer)) {
      s.before += s.since;
      if (said.stop) s.held = true;
      else if (asksRest(said.text)) s.held ||= restStays(said.text);
      else if (!said.peer && ordersWork(said.text, { plan, before: s.before > 0 })) s.held = false;
      s.word = { id: String(e.uuid ?? e.promptId ?? `line ${n}`), at: ms(e.timestamp), text: said.text, stop: said.stop === true, peer: said.peer === true };
      s.since = 0;
      s.asking = '';
      if (waits() && !said.stop && !said.peer && !asksRest(said.text) && !/[?？؟]\s*$/.test(said.text) && !ASKING.test(said.text)) s.came = true;
    }
    if (typeof e.message?.content === 'string' && s.sent.size) answered(e.message.content);
    for (const b of content) {
      if (b?.type !== 'tool_result') { if (s.sent.size) answered(b?.text); continue; }
      const call = calls.get(b.tool_use_id);
      if (!call) { if (s.sent.size) answered(textOf(b.content)); if (b.tool_use_id === s.asking && b.is_error !== true) s.asking = ''; continue; }
      calls.delete(b.tool_use_id);
      if (READS.test(call.name)) {
        const text = textOf(b.content);
        if (s.sent.size) answered(text);
        if (waits() && answers(text)) s.came = true;
        continue;
      }
      const seq = POSTS.test(call.name) ? Number(/Posted as #(\d+)/.exec(textOf(b.content))?.[1] ?? NaN) : 0;
      if (b.is_error === true || Number.isNaN(seq)) continue;
      const act = actOf(call.name, call.input, { known, jobFile, plan });
      if (POSTS.test(call.name)) s.room = true;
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
      if (act.done) s.done = String(b.tool_use_id);
    }
  }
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
/**
 * Whether a chat's last message waits for a person: a line `Need:`, `Wall:`, `Waiting:` or `From you:` that names something, a question at
 * its end, or, near its end, a person who has something to do or say: the reader ("your yes", "is yours"), an owner of the
 * plan by name (`owners`), somebody spoken of, or a step only hands do. A question or a line that asks only for work waits
 * for nobody: what is next is in the plan. `usage(step)` says that a Wall: line is only a usage limit, no wall (ub1).
 */
export function asksPerson(message, { owners = [], usage = () => false } = {}) {
  const t = plain(message);
  for (const m of t.matchAll(/^[^\p{L}\p{N}\n]*(Need|Wall|Waiting(?: (?:for|on) \w+)?|From you)[*_]*:[*_]*[ \t]*(\S.*)$/gimu)) if (!FOR_NOTHING.test(m[2]) && !(/^wall$/i.test(m[1]) && usage(m[2])) && !(/^waiting/i.test(m[1]) && FOR_WORK.test(m[2]))) return true;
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
 * A stop → what it brings, { act, why, job, note, rec }: act 'quiet', 'wake' (hold it and name `job`), 'line' (hold it once
 * for the one line in the room) or 'say' (that line to the person: the chat has no room); why, one word; note: whether the
 * chat now stands still and is written down; rec: the counters of its record. Pure.
 *   chat     chatState()'s answer;  plan: planJobs(), or null when the plan can't be read;
 *   event    the Stop hook's input;  timer: a timer of the chat's own is due soon;
 *   kept     the keep rule's word on this stop ('' with no known goal; 'chat cap': GATE.md line 28's, which stands here
 *            too), goal: that goal's job;
 *   limit    the person's newest signed word rests the chat: 'typed' or 'room', where they signed it, or '';
 *   rec      the chat's record from its last stop, or null;  prompted: a prompt came since (the hook saw it): without one no
 *            person wrote, whatever a line of the transcript looks like, and the counters stand;
 *   tell     hold no stop, only write down that the chat stands still (`go on: tell`);
 *   ready(own)  the ready jobs, best first, `own` being the ones it holds;  give(id): takes the job for this chat, false
 *            when another chat has it.
 */
export function stillStop({ chat, plan = null, event = {}, timer = false, kept = '', goal = '', limit = false, rec = null, prompted = true, tell = false, owners = [], usage, ready = () => [], give = () => true, now = Date.now() }) {
  let r = null;
  const quiet = (why, note = false) => ({ act: 'quiet', why, job: '', note, rec: r });
  if (!chat?.word) return quiet('nobody wrote');
  if (/^sdk/i.test(chat.entry)) return quiet('a script\'s run');
  if (!plan?.size) return quiet('no plan');
  const runs = runsOwn(event);
  if (runs === 'agent' || kept === 'waiting' || timer) return quiet('its own work runs');
  const out = runs === 'shell' ? 'runs' : [...chat.sent.values()].some((t) => Math.abs(now - t) < STILL.givenHours * HOUR) ? 'sent' : '';
  const same = Boolean(rec) && (rec.word === chat.word.id || !prompted), still = same && rec.mark === chat.mark;
  r = { word: chat.word.id, mark: chat.mark, done: chat.done, wakes: still ? Number(rec.wakes) || 0 : 0, all: same && rec.done === chat.done ? Number(rec.all) || 0 : 0, line: false, named: still && Array.isArray(rec.named) ? rec.named : [] };
  r.line = rec?.line === true && (still || r.all >= STILL.most);
  if (chat.word.stop || limit || asksRest(chat.word.text)) {
    // A limit read in a brief is a doubtful one: the chat rests on it, and the others are told, so none stands still unseen.
    if (!chat.word.stop && limit !== 'room' && !chat.word.peer && chat.word.text.length > STILL.brief) return quiet('asked before', chat.since > 0);
    return quiet('asked to rest', chat.word.peer && !limit && chat.since > 0);
  }
  if (chat.queued > 0) return quiet('a prompt waits', chat.since > 0 || chat.before > 0); // told of only if it never starts
  if (lower(event.permission_mode) === 'plan') return quiet('plan mode');
  if (kept === 'stand aside' || kept === 'error' || kept === 'limit') return quiet(kept);
  if (!chat.since && !chat.came && (chat.word.peer || !ordersWork(chat.word.text, { plan, before: chat.before > 0 }))) return quiet(out || 'answered', chat.before > 0);
  if (chat.held || (!chat.word.peer && mayRest(chat.word.text) && !ordersWork(chat.word.text, { plan, before: true }))) return quiet(out || 'asked before', true);
  if (out) return quiet(out, true);
  if (kept === 'wall' || chat.asking || (!chat.came && ['Need', 'Blocked'].includes(chat.last?.word)) || asksPerson(event.last_assistant_message, { owners, usage })) return quiet('answer', true);
  if (kept === 'chat cap' || (kept === 'cap' && chat.own.get(goal) !== 'Done')) return quiet('capped', true);
  if (kept === 'cap') r.wakes = Math.max(r.wakes, STILL.wakes - 1); // the keep rule held it already: one wake is left
  const own = [...chat.own].filter(([id, w]) => (w === 'Claim' || w === 'Running' || (w === 'Need' && chat.came)) && id !== goal).map(([id]) => id);
  const jobs = ready(own).filter((id) => id !== goal && !['Done', 'Merged', 'Mission', 'Held', 'Stalled'].includes(chat.own.get(id)));
  if (!jobs.length) return quiet('none ready', true);
  if (tell) return quiet('a job is ready', true);
  if (r.wakes < STILL.wakes && r.all < STILL.most) {
    const order = [...jobs.filter((id) => own.includes(id)), ...jobs.filter((id) => !own.includes(id) && !r.named.includes(id)), ...jobs.filter((id) => !own.includes(id) && r.named.includes(id))];
    const job = order.find((id) => own.includes(id) || give(id));
    if (!job) return quiet('all given', true);
    return { act: 'wake', why: 'a job is ready', job, held: own.includes(job), note: false, rec: { ...r, wakes: r.wakes + 1, all: r.all + 1, named: [...new Set([...r.named, job])].slice(-20) } };
  }
  if (r.line) return quiet('told', true);
  return { act: chat.room ? 'line' : 'say', why: 'no job moved', job: jobs[0], note: true, rec: { ...r, line: true } };
}

/** The words of a held stop. They name a job by its id, never by words of the plan. */
export function wakeWords({ job, machine = 'here', room = false, held = false, sends = false }) {
  const id = nameOf(job), pc = nameOf(machine) || 'here';
  const how = held ? 'This chat holds it: go on with it.'
    : room ? `Read the room first; if someone holds it, take the next ready job. ${sends ? 'Send it out with a Mission: line, or post' : 'Post'} "Claim: ${id} ${pc} self"${sends ? ' and do it here' : ', then start'}.`
      : 'Set its line to "status in progress", then start.';
  return `AIsle: this chat stopped, and job ${id} of ${PLAN_FILE} is ready. ${how} If only an answer can move you, end with a line "Waiting: <for what>" and you are left alone.`;
}
export const lineWords = ({ machine = 'here' } = {}) => `AIsle: this chat was woken and no job moved. Post this one line in the room and end your turn: "Idle: ${nameOf(machine) || 'here'}". After it nothing wakes this chat until its person writes or a job of its moves.`;
export const sayWords = ({ job } = {}) => `AIsle: this chat stands still while job ${nameOf(job)} is ready, and waking it moved nothing. Write to it to go on.`;

// -- Told to the others.

const WHY_TOLD = Object.freeze({ answer: 'it waits for an answer', answered: 'it answered and went no further', 'asked before': 'something its person wrote may ask it to stop there', runs: 'a program it started still runs', sent: 'it waits for a job it sent out', 'a prompt waits': 'a message waits there' });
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
    out.push({ rec, to, minutes, job, text: `the chat in the folder "${where}" has stood still for ${long} while job ${job} is ready${WHY_TOLD[rec.why] ? ` (${WHY_TOLD[rec.why]})` : ''}` });
  }
  return out;
}
/** Whether a prompt's text may be a person's: not a notification's, nor another chat's message. */
export const mayBeTyped = (prompt) => { const t = String(prompt ?? ''); return t.trim() !== '' && !SENT_BY_PROGRAM.test(t); };

/** The hooks module's reader: text through `$.fs`, null when a file is not there. Never throws. */
export const ioFromHooks = ($) => ({
  text: async (p) => { try { return (await $.fs.exists(p)) ? String(await $.fs.read(p)) : null; } catch { return null; } },
});

/** findGoal and roomLimitRecord are called by keep-hook.mjs, the runner kg4 wired in hooks.json. */
export const KEEP = Object.freeze({ wired: KEEP_WIRED, findGoal, pickGoal, roomLimitRecord, ioFromHooks, projectRoot });
