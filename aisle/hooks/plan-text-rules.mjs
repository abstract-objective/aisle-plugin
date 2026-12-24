// A plan's text put into a post by the plugin, not typed by the assistant (job ff1): what the module beside it, plan-text.mjs,
// decides, kept apart from Claude Code so node can test it.
//
// Why: bringing a room's plan up to date took 23 posts of 345,000 characters in all (2026-12-23), which the assistant typed out
// although a tool had just written them on the same computer: about 150,000 tokens, at the 2.3 characters a token counted since.
//
// How: our tools (tools/to-plugin.mjs, and post-plan.sh of the skill bring-project), told --to-plugin, write each text into
// `plan-texts` in the plugin's own data folder, in a file named by the first 16 hex characters of the text's SHA-256, and print
// two lines for it:
//
//   text: on my computer #5f3a9c2e7b1d4f60
//   Plan 7/21 #ab12cd:
//
// The assistant posts those two lines, and the module puts the text in their place before anything else looks at the call. The
// number stands first, and the text's own first line under it, for the rooms where no such module ran: a message's first line
// decides whether it is a block of a plan, so no reader, of this server or an older one, ever takes the two lines for one.
//
// What a message in a room can never do is have another file sent. The lines name no path, only the text's own number, so no
// link, no "..", no other folder and no other computer can be spelled in them; who knows the number of a text has had the text,
// or saw our tool print it; and what is read goes out only when it is the very text that has this number, starts with the line
// the assistant posted, and that line is one our tools write over a block of a plan (PLAN_HEADS). Anything short of that posts
// nothing and says why. That proves the text, not who kept it there: whoever can write into that folder could post it as well.
import { sha256hex } from './computer-rules.mjs';

/** The tool it looks at, by the name the model calls it. */
export const POST_TOOL = /^mcp__.+__post_message$/;

/** The folder of the texts, in the plugin's data folder. */
export const TEXTS_FOLDER = 'plan-texts';

/** The most characters of a message (engine/aisle/chat.mjs MESSAGE_MAX), and the most bytes of one that are read. */
export const TEXT_MAX = 16_000;
export const TEXT_BYTES = 4 * TEXT_MAX;

/** The first lines our tools write over a plan's messages: engine/aisle/plan.mjs PLAN_HEADS, held equal by a test. */
export const PLAN_HEADS = Object.freeze([
  /^(Plan|Summary|Status|Briefs|Done)(?:\s+(\d{1,3})\/(\d{1,3})\s+#([a-z0-9]{1,12}))?:$/,
  /^Plan patch on ([0-9a-f]{7,40}) #([a-z0-9]{1,12}):$/,
  /^Now: (\S+) blob (\S+) as of (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) \| (.*)$/,
  /^Pulse:$/,
]);

/** Our tools' line with a number of ours in it, however it is written: marks in it, other words for whose computer, a digit too few. */
const WHOLE = /(?<![a-z0-9])text[\W_]*on[\W_][^\n]{0,30}?computer[\W_]*(?:(?=\d*[a-f])[0-9a-f]{13,17}|\d{16})(?![0-9a-f])/i;
/** Our line alone on a line, after marks or a list's number, with a number of any length or none. */
const ALONE = /^[\W\d_]*text[\W_]*on[\W_][^\n]{0,30}?computer[\W_]*(?:[0-9a-f]+[\W_]*)?$/i;
/** Our line without its first word, alone on a line with its whole number: "text:" reads like the name of the field it goes into, so a model may leave it out. */
const BARE = /^[\W\d_]*on[\W_][^\n]{0,30}?computer[\W_]*(?:(?=\d*[a-f])[0-9a-f]{13,17}|\d{16})[\W_]*$/i;
/** So many characters somebody may write round our line, or in the place of a text. A longer block of a plan may quote that line. */
const A_FEW = 1_000;
/** A line of a plan: an Owner, an Overseer, a Domain, or a job with its fields. */
const LINE = /^[\W\d]*(?:(?:owner|overseer|(?:sub[- ]?)?domain)\s*:|job\b[^:|]*:.*\|\s*(?:owner|agent|status|blocks|done when)\b)/i;
/** The first line of a brief, and of an archive. */
const BRIEF_HEAD = /^Brief ([A-Za-z0-9][A-Za-z0-9._-]{0,40}):$/;
const DONE_HEAD = "# The plan's done jobs";

/**
 * Whether a post names a text instead of holding it: engine/aisle/plan.mjs namesText, which says what is held back and why, held
 * equal by a test. Nothing of such a post goes as it is: the room would not have the text, and the assistant would hear "Posted".
 */
export function namesText(body) {
  const s = String(body ?? ''), lines = s.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean), few = lines.length < 3;
  const isHead = (l = '') => PLAN_HEADS.some((h) => h.test(l)), holds = lines.some((l) => LINE.test(l) || BRIEF_HEAD.test(l));
  // The one over the other, in any post. People put "Status:" and "Done:" over their own words too, so those count under a whole number,
  // or with nothing else.
  if (lines.some((l, i) => ALONE.test(l) && isHead(lines[i + 1]) && (few || /\d/.test(lines[i + 1]) || WHOLE.test(l)))) return true;
  // The same without "text:", over one of our first lines, that one in a list, a quote or code as well, or with nothing else.
  if (lines.some((l, i) => BARE.test(l) && (lines.length < 2 || isHead(lines[i + 1]?.replace(/^[\W\d_]+|(?<![`*_])[`*_]+$/g, ''))))) return true;
  if (lines.length < 2 && PLAN_HEADS[0].exec(lines[0] ?? '')?.[2]) return true;
  // People write "Done:" over no archive, and "Plan:" or "Briefs:" over no line of a plan, too: that is chat, and no chat holds the first.
  const block = isHead(lines[0]) && (lines[0] === 'Done:' ? String(lines[1]).startsWith(DONE_HEAD) : holds || !/^(?:Plan|Briefs):$/.test(lines[0]));
  if (!block) return WHOLE.test(s);
  // So short a block quotes it only in a line of a plan; a summary, a status or a brief may anywhere.
  return s.length < A_FEW && (few || !/^(?:Summary|Status|Briefs)\b/.test(lines[0])) && lines.some((l) => WHOLE.test(l) && !LINE.test(l));
}

/** The two lines as our tools print them, "text:" left out or not → { head, id }; null for anything else, more lines or another order included. */
export function namedText(body) {
  const lines = String(body ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const id = lines.length === 2 ? /^(?:text: )?on my computer #([0-9a-f]{16})$/.exec(lines[0])?.[1] : null;
  return id && PLAN_HEADS.some((h) => h.test(lines[1])) ? { head: lines[1], id } : null;
}

/** The number a text is kept under: the first 16 hex characters of its SHA-256. */
export const textIdOf = async (text) => (await sha256hex(text)).slice(0, 16);

/** The two lines for a text: its number, and its own first line (tools/to-plugin.mjs prints them). */
export const linesFor = (text, id) => `text: on my computer #${id}\n${text.split('\n', 1)[0].trim()}`;

/** Whether what was read is the text these two lines stand for: its number, its first line, and a length a room takes. */
export const isNamedText = async (text, { head, id }) => text.length <= TEXT_MAX
  && text.split('\n', 1)[0].trim() === head && (await textIdOf(text)) === id;

/**
 * The refusal: nothing was posted, why, and what to do from here on, so that no message goes twice. `again`: the same command may
 * help, as it writes the text once more; its parts have another "#" when the plan changed since, and then none of the old ones counts.
 */
export const notPosted = (why, again = false) => `Not posted: ${why}. ${again
  ? 'If these are the two lines as they were printed, run the command that printed them again and go on from this message (from the first, if its parts have a new # now). If that fails too, run it without --to-plugin, and post this text and those after it yourself.'
  : 'Run the command that printed these lines again without --to-plugin, and post this text and those after it yourself, as it then says.'}`;
/** The refusal of lines that name a text and are not the two our tools print. */
export const NOT_THE_LINES = 'Not posted: a post that names a plan\'s text on this computer holds exactly the two lines our tool printed for it, '
  + 'and nothing else. Post them like that, or run that command again without --to-plugin, and post this text and those after it yourself. '
  + 'To write about these lines, in a plan too, use your own words.';
