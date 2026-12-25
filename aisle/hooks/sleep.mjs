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
// every prompt, and its input has no origin field, so the text has to tell. What the app, another chat, a helper or a
// program put there is cut out of it, and what the person pasted, where the app marks it; only what is left counts as
// their words (ownWords, job sf5). A scheduled prompt (/loop, CronCreate, ScheduleWakeup) is told by the chat's own
// transcript: its text is the prompt a CronCreate or ScheduleWakeup call in this chat set, or the text of an earlier turn
// the transcript marks scheduled. Anything else is typed.
import { openSync, fstatSync, readSync, closeSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** How much of the transcript's end is read: AIsle's answers while the person sleeps repeat the line, so the newest is near. */
export const TAIL_BYTES = 4 * 1024 * 1024;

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

/**
 * A tag in which Claude Code's app sets words that its person did not type. Its name has a hyphen or a low line
 * (<task-notification>, <agent-message from="...">, <ide_selection>), as HTML's own have none; <channel ...> is the app's
 * too. <command-...> and <bash-input> hold typed words. A paste stands in <pasted_content id="...">, closed with the same
 * id, which the pasted text cannot know.
 */
const NAME = 'pasted_content id="[^"<>]*"|[a-z]+(?:[-_][a-z]+)+|channel';
const APP_TAG = new RegExp(`</(${NAME})(?:\\s[^<>]*)?>|<(?!command-|bash-input\\b)(${NAME})(?=[\\s>])`, 'g');
/** What a block leaves where it stood: no word and no blank, so the words on its two sides never make one phrase. */
const CUT = '\uFFFC';
/** The app's own words in front of such a block, up to its tag and with no tag in them, and in the paragraph behind another chat's. */
const FRONT = /(^|\n)[ \t]*(?:Another Claude session sent a message[^\n<]*:\s*(?=<(?:agent|cross-session)-message[\s>])|\[SYSTEM NOTIFICATION\b[^<]{0,400}(?=<task-notification[\s>]))/g;
const BEHIND = /^\s*Th(?:is|at)\b[^\n]*\bnot typed by your user\b[^\n]*/;
/** The listener's line without a tag: each says one of the two. A room's title in it has no < and no line end (listen.sh). */
const WAKE = /(^|\n)[ \t\uFFFC]*AIsle: [^\n]*\b(?:Call read_chat|[Tt]ell your user)\b[^\n]*/g;
/** The app's lines behind which nothing says where the other's words end: all that follows counts as theirs. */
const LINES = 'Another Claude session sent a message(?: while you were working)?:|\\[SYSTEM NOTIFICATION\\b|\\[Cross-session [a-z ]+ notice\\]|Stop hook feedback:\\s*\\n|(?:Background|Task) \\(from the session that started this one\\):';
const OPEN = new RegExp(`(?:^|\\n)[ \\t]*(?:${LINES})`);
/** The same at the end of the person's words, and there too a block of the app that is never closed. */
const TO_END = new RegExp(`(?:^|\\n)[ \\t\\uFFFC]*(?:${LINES}|<(?:task-notification|system-reminder|agent-message|cross-session-message|ci-monitor-event|side-sessions-event)[\\s>])[\\s\\S]*$`);

/**
 * The words of a prompt that the person may have typed, '' when it holds none (job sf5: a helper's report that began with
 * "Good night!" asked the chat for "Asleep:"). "[pasted]" stands where they pasted: they are here, the words are not theirs.
 *
 * What stands in a block is a stranger's, who may write any tag or line there, to look typed (row D280). So wherever a text
 * can be read in two ways, it is theirs: a block ends at the last closing tag of its name in the whole prompt, a block that
 * opens in it takes it on to its own last one, and one of the LINES between its first closing tag and that end takes the
 * rest. A person's words between two blocks of one name are lost by that; the app sets its reminders in front of them,
 * never behind. A tag that is never closed is only named there. The time grows with the length alone.
 */
export function ownWords(prompt) {
  const t = String(prompt ?? '').replace(FRONT, '$1'), tags = [...t.matchAll(APP_TAG)], last = new Map(), blocks = [];
  const after = (m) => m.index + m[0].length;
  for (const m of tags) if (m[1]) last.set(m[1], after(m));
  for (const [i, m] of tags.entries()) {
    const name = m[2], end = last.get(name) ?? 0, b = blocks.at(-1);
    if (!name) continue;
    if (b && m.index < b.end) {
      if (end > m.index && !b.paste) b.end = Math.max(b.end, end);
    } else if (end > m.index) {
      let j = i + 1;
      while (tags[j][1] !== name) j += 1;
      const sure = after(tags[j]), paste = name.startsWith('pasted_content id=');
      blocks.push({ from: m.index, sure, end: paste ? sure : end, paste });
    }
  }
  let at = 0, own = '';
  const upTo = (to) => (at ? t.slice(at, to).replace(BEHIND, '') : t.slice(0, to));
  for (const b of blocks) {
    own += upTo(b.from) + (b.paste ? '[pasted]' : CUT);
    at = OPEN.test(t.slice(b.sure, b.end)) ? t.length : b.end;
    if (at === t.length) break;
  }
  own = (own + upTo(t.length)).replace(WAKE, '$1').replace(TO_END, '');
  return /[^\s\uFFFC]/.test(own) ? own.trim() : '';
}

/** Whether this UserPromptSubmit is a turn the person typed: not a wake, a notification, another chat's message or a scheduled prompt. */
export function personTurn(event, lines = []) {
  if (!event || event.hook_event_name !== 'UserPromptSubmit') return false;
  const prompt = String(event.prompt ?? '').trim();
  if (!ownWords(prompt)) return false;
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

/** Whether the person's own words say they are going to sleep. */
export const sleepWordsIn = (prompt) => SLEEP_WORDS.test(ownWords(prompt));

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
  if (!event || typeof event !== 'object' || !personTurn(event)) return;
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
