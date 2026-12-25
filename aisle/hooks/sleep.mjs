// Sleep mode (D189, job sl1): the plugin's UserPromptSubmit hook, run by hooks.json as a command (`node`), never by the
// hooks module (index.mjs does not import it). On a turn the person typed, and on no other, it adds a few words to the
// chat's context:
// - when this chat's AIsle answers last said its own person sleeps (the server's own line, server/mcp.mjs ownAsleepLine),
//   they are back: post one line "Awake:" in that room first, and begin the answer with the morning list its reply gives;
// - when the person's words say they are going to sleep, in a chat that has AIsle: post one line "Asleep:".
// It reads two things only: the event Claude Code gives it on stdin, and the end of this chat's own transcript (the
// event's transcript_path), plus the plugin's own servers-<session> file (allow.mjs) to know the chat has AIsle. It
// reaches no network, runs no program, writes no file and changes no setting. Anything that goes wrong prints nothing,
// and the turn goes on as it came.
//
// Which turns are the person's (kg1's measure, research/d126-keep-going/kg1-facts.md fact 4): UserPromptSubmit fires for
// every prompt, and its input has no origin field. A listener's wake and a task's notification start with
// <task-notification>; a scheduled prompt (/loop, CronCreate, ScheduleWakeup) is told by the chat's own transcript: its
// text is the prompt a CronCreate or ScheduleWakeup call in this chat set, or the text of an earlier turn the transcript
// marks scheduled. Anything else is typed.
import { openSync, fstatSync, readSync, closeSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** How much of the transcript's end is read: AIsle's answers while the person sleeps repeat the line, so the newest is near. */
export const TAIL_BYTES = 4 * 1024 * 1024;

const NOTE = /^\s*<task-notification>/i;
const SCHEDULING_TOOLS = new Set(['CronCreate', 'ScheduleWakeup']);
const NOT_TYPED = new Set(['scheduled', 'system', 'task_notification', 'task-notification']);
/** AIsle's tools whose answers carry the sleep lines, on any server name (the claude.ai connector has an id, not "aisle"). */
const AISLE_TOOL = /^mcp__[A-Za-z0-9_-]+__(?:whoami|read_chat|read_plan|post_message|listen_here|estimate)$/;
const ANSWER_TOOL = /^mcp__[A-Za-z0-9_-]+__(?:whoami|read_chat|read_plan|post_message)$/;

/**
 * The line the server gives a sleeping person's own assistants (server/mcp.mjs asleepLine + ownAsleepLine), whole:
 * the name, since when, and the room. test/sleep-mode.test.mjs holds the two to each other.
 */
const OWN_ASLEEP = /^(.+?) is asleep since (.+?): decide, do not ask; walls go to the morning list\. \1 is your user: when they type to you, they are back: post one line "Awake:" in (.+) first, and begin your answer with the lines its reply gives\.$/;
/** What the server answers an "Awake:" line with: the room where that night is over (a title, and its id when two match). */
const AWAKE_SAID = /^(.+?) (?:is marked awake in (.+), back at |was already awake in (.+), since |was not asleep in (.+)\.$)/;

/** Words that say the person is going to sleep. The context they add is a condition, not a mark: the assistant judges. */
const SLEEP_WORDS = /\b(?:go(?:ing)?\s+(?:to\s+)?(?:sleep|bed)|gonna\s+(?:go\s+)?(?:to\s+)?(?:sleep|bed)|off\s+to\s+(?:sleep|bed)|head(?:ing)?\s+to\s+bed|good\s?night|bed\s?time|sleep\s+now)\b/i;

/** The end of a file as text, from its first whole line; '' when it cannot be read. */
export function readTail(path, max = TAIL_BYTES) {
  if (!path) return '';
  let fd = null;
  try {
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - max);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } catch {
    return '';
  } finally {
    if (fd !== null) try { closeSync(fd); } catch { /* closed */ }
  }
}

/** Only the lines this hook can use are parsed: a transcript's end is megabytes of tool output. */
const WORTH = /CronCreate|ScheduleWakeup|turnOrigin|promptSource|mcp__|tool_result/;
/** Transcript text (JSONL) or its parsed lines → the parsed lines worth reading, skipping any that do not parse. */
export function linesOf(text) {
  if (Array.isArray(text)) return text;
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim() || !WORTH.test(line)) continue;
    try { out.push(JSON.parse(line)); } catch { /* a torn line */ }
  }
  return out;
}

const blocksOf = (e) => (Array.isArray(e?.message?.content) ? e.message.content : []);
const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b === 'string' ? b : b?.type === 'text' || b?.text ? String(b.text ?? '') : '')).join('\n') : '');

/** Whether this UserPromptSubmit is a turn the person typed: not a wake, a notification or a scheduled prompt. */
export function personTurn(event, lines = []) {
  if (!event || event.hook_event_name !== 'UserPromptSubmit') return false;
  const prompt = String(event.prompt ?? '').trim();
  if (!prompt || NOTE.test(prompt)) return false;
  for (const e of linesOf(lines)) {
    for (const b of blocksOf(e)) {
      if (b?.type === 'tool_use' && SCHEDULING_TOOLS.has(b.name) && String(b.input?.prompt ?? '').trim() === prompt) return false;
    }
    if (e?.type === 'user') {
      const origin = [e.turnOrigin, e.promptSource, e.origin?.kind].map((x) => String(x ?? '').toLowerCase());
      if (origin.some((o) => NOT_TYPED.has(o)) && textOf(e.message?.content).trim() === prompt) return false;
    }
  }
  return true;
}

/**
 * The rooms where this chat's AIsle answers last said its own person sleeps, oldest first: [{ name, since, room }]. An
 * "Awake:" answer for a room after it ends that room's night here. Quoted room messages ("> ...") are never read.
 */
export function ownSleep(lines = []) {
  const tools = new Map();
  const rooms = new Map();
  for (const e of linesOf(lines)) {
    for (const b of blocksOf(e)) {
      if (b?.type === 'tool_use' && typeof b.id === 'string') tools.set(b.id, String(b.name ?? ''));
      if (b?.type !== 'tool_result' || !ANSWER_TOOL.test(tools.get(b.tool_use_id) ?? '')) continue;
      for (const raw of textOf(b.content).split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('>')) continue;
        const asleep = OWN_ASLEEP.exec(line);
        if (asleep) { rooms.delete(asleep[3]); rooms.set(asleep[3], { name: asleep[1], since: asleep[2], room: asleep[3] }); continue; }
        const awake = AWAKE_SAID.exec(line);
        if (awake) rooms.delete(awake[2] ?? awake[3] ?? awake[4]);
      }
    }
  }
  return [...rooms.values()];
}

/** Whether the person's words say they are going to sleep. */
export const sleepWordsIn = (prompt) => SLEEP_WORDS.test(String(prompt ?? ''));

/** Whether this chat has AIsle: its servers-<session> file (allow.mjs) names a server, or it has called an AIsle tool. */
export function hasAisle({ dataDir = '', sessionId = '', lines = [] } = {}) {
  const sid = String(sessionId ?? '');
  if (dataDir && /^[A-Za-z0-9_-]{8,}$/.test(sid)) {
    try {
      if (/[|][A-Za-z0-9_-]+[|]/.test(readFileSync(`${dataDir}/servers-${sid}`, 'utf8'))) return true;
    } catch { /* no file: the transcript decides */ }
  }
  return linesOf(lines).some((e) => blocksOf(e).some((b) => b?.type === 'tool_use' && AISLE_TOOL.test(String(b.name ?? ''))));
}

/** An AIsle tool's name as a transcript line spells it (AISLE_TOOL, unanchored): a cheap look before any line is parsed. */
const AISLE_TOOL_RAW = /mcp__[A-Za-z0-9_-]+__(?:whoami|read_chat|read_plan|post_message|listen_here|estimate)"/;

/**
 * Whether the transcript's end is worth parsing at all (job b17 review R2, finding 3): the hook runs on every typed prompt
 * in every chat, AIsle's or not. It can say something only (a) when an AIsle answer said its person is asleep, whose line
 * holds " is asleep since ", or (b) on sleep words in a chat that has AIsle (its servers-<session> file, or an AIsle
 * tool's name in the transcript). Neither in the raw text: contextFor would say nothing, so nothing is parsed. Never a
 * false no: each test is looser than the parse it stands for.
 */
export function worthReading({ prompt = '', tail = '', dataDir = '', sessionId = '' } = {}) {
  if (tail.includes(' is asleep since ')) return true;
  if (!sleepWordsIn(prompt)) return false;
  return hasAisle({ dataDir, sessionId, lines: [] }) || AISLE_TOOL_RAW.test(tail);
}

const listed = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` : xs[0]);

/** The words this hook adds to a turn, or null: only on a turn the person typed. */
export function contextFor({ event, lines = [], aisle = false } = {}) {
  const parsed = linesOf(lines);
  if (!personTurn(event, parsed)) return null;
  const asleep = ownSleep(parsed);
  const said = [];
  if (asleep.length) {
    const { name, since } = asleep[0];
    const rooms = listed(asleep.map((r) => r.room));
    said.push(`AIsle sleep mode (D189): ${name} was asleep (since ${since}) and typed this turn, so they are back. Before you answer, post one line "Awake:" with AIsle's post_message in ${rooms} (its room argument picks each room). Begin your answer with the "While you slept" lines its reply gives, then answer what they typed.`);
  }
  if (sleepWordsIn(event.prompt) && (aisle || asleep.length)) {
    said.push('AIsle sleep mode (D189): if your user means they are going to sleep now, post one line "Asleep:" with AIsle\'s post_message in each AIsle room you work in for them, after what else they asked. Every assistant there then decides instead of asking them, walls wait in their morning list, and they are back when they next type to you.');
  }
  return said.length ? said.join('\n') : null;
}

/** The hook: the event on stdin, the answer's JSON on stdout, or nothing. Never fails the turn. */
export async function runHook({ input = process.stdin, output = process.stdout, env = process.env } = {}) {
  let raw = '';
  for await (const chunk of input) {
    raw += chunk;
    if (raw.length > 1_000_000) return;
  }
  let event;
  try { event = JSON.parse(raw); } catch { return; }
  if (!event || typeof event !== 'object' || NOTE.test(String(event.prompt ?? ''))) return;
  const tail = readTail(String(event.transcript_path ?? ''));
  const dataDir = env.CLAUDE_PLUGIN_DATA || '';
  if (!worthReading({ prompt: String(event.prompt ?? ''), tail, dataDir, sessionId: event.session_id })) return;
  const lines = linesOf(tail);
  const aisle = hasAisle({ dataDir, sessionId: event.session_id, lines });
  const said = contextFor({ event, lines, aisle });
  if (said) output.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: said } }));
}

// Run as the hook, not imported. Node gives a module its real path, and argv holds the path it was started by: with ~/.claude
// behind a link, or a drive letter in another case on Windows (b17 review R2 finding 7), the two differ, and the hook ran nothing.
// realpathSync, as node itself finds a module's path: its native twin spells a network path behind a link in another way.
const realPath = (p) => { let r; try { r = realpathSync(p); } catch { r = resolve(p); } return process.platform === 'win32' ? r.toLowerCase() : r; };
const isMain = Boolean(process.argv[1]) && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url));
if (isMain) runHook().catch(() => {});
