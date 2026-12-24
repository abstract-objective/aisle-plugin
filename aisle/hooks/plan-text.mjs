// A plan's text put into a post by the plugin, not typed by the assistant (job ff1): the rules, and what a message in a room
// can never do with them, are in plan-text-rules.mjs. A hooks module, like computer.mjs: no Node, `$` reaches everything
// outside. It reaches no network, starts no program and writes nothing: it reads one file, of the plugin's own data folder,
// and only for a post to an AIsle room whose lines name one. Every other call goes on as it came, before anything is read.
//
// Unlike the other modules it does not let a call go ahead when something goes wrong: the two lines alone say nothing to a
// room, so then nothing is posted, and the assistant hears why. It is registered before the guard (acting.mjs), which so
// reads the text itself, as it reads every other post; and Claude Code asks the person with the text, as it always did.
import { aisleRoom } from './computer-rules.mjs';
import { dataFolderFromRoot, onWindows } from './reopen-rules.mjs';
import { POST_TOOL, TEXTS_FOLDER, TEXT_BYTES, namesText, namedText, isNamedText, notPosted, NOT_THE_LINES } from './plan-text-rules.mjs';

/** The plugin's data folder: known from its own place, else (a copy run with --plugin-dir) as Claude Code names it. Or null. */
async function dataFolder($) {
  const known = dataFolderFromRoot($.plugin.root);
  if (known) return known;
  try {
    const named = String((await $.process.hookEnv()).CLAUDE_PLUGIN_DATA || '');
    return (onWindows(named) ? named.replace(/\\/g, '/') : named) || null;
  } catch { return null; }
}

const UNREAD = 'the AIsle plugin could not read the text these lines name';

/** What the two lines stand for → { text }, or { deny } with why there is none. */
async function textFor($, body) {
  const named = namedText(body);
  if (!named) return { deny: NOT_THE_LINES };
  const data = await dataFolder($);
  if (!data) return { deny: notPosted('the AIsle plugin does not know its own folder on this computer') };
  const file = `${data}/${TEXTS_FOLDER}/${named.id}.txt`;
  if (!(await $.fs.exists(file))) return { deny: notPosted(`the text #${named.id} is not in the AIsle plugin's folder on this computer`, true) };
  // One look, and never more than a message can hold: what is checked is what goes.
  const text = String(await $.fs.read(file, { offset: 0, length: TEXT_BYTES }));
  return (await isNamedText(text, named)) ? { text } : { deny: notPosted(`what is kept as #${named.id} is not the text these lines were printed for`, true) };
}

export const register = (on) => {
  on('tool.call', { tool: POST_TOOL }, async ($, e, next) => {
    if (!namesText(e.body)) return next(e);
    let found;
    // What fails is caught here and not left to the .catch below: of a plugin's hooks on one call Claude Code asks only the first
    // one's (measured on 2.1.355, research/plan-from-file/NOTES.md), and that is another module's, which lets the call go.
    try { found = aisleRoom(await $.tool.list(), e.tool) ? await textFor($, e.body) : null; } catch { found = { deny: notPosted(UNREAD) }; }
    if (!found) return next(e);   // another app's post_message
    return found.deny ? { deny: found.deny } : next({ ...e, body: found.text });
  }).catch(($, e, next) => (next.called || !namesText(e.body) ? next(e) : { deny: notPosted(UNREAD) }));
};
