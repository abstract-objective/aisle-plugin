// The AIsle plugin's one hooks module: Claude Code loads one per plugin (`claude plugin validate` refuses a
// second, measured 2026-10-08), so every feature is registered here, each from its own file: the self-update
// (D48, update.mjs), the way back after a restart (D56, reopen.mjs) and "no AIsle tools here" (D69, link.mjs).
// Each draws its own strip above the chat box and passes to the next when it has nothing to show, in that
// order, so a chat never shows more than one of them at a time. A fourth draws nothing: each chat's own read
// mark (job d23, chat-mark.mjs) names the chat in AIsle's read_chat and whoami. A fifth draws nothing either: each
// computer's own identity (D124, job f23, computer.mjs) names the computer, and the chat, in post_message and listen_here.
// A sixth, run from those two, draws nothing: it writes which of the chat's servers are AIsle's, so listen.sh lets AIsle's
// four reads run with no prompt there alone (D161, job d161h, allow.mjs). A seventh draws nothing either: "Don't ask me"
// (D118, job a12, acting.mjs) keeps the person's one yes in a folder from their own click, and refuses the never list in
// a turn the room woke there, until the person writes. An eighth draws last: the one yes (job su3, auto-update.mjs),
// asked once per computer, which on yes turns on Claude Code's own plugin updates for AIsle in the person's user
// settings, so the plugin stays current with no AIsle code in the loop. A ninth draws nothing: a plan's text, which our own
// tool wrote on this computer, is put into the post that names it, so no assistant types it out (job ff1, plan-text.mjs).
import { register as registerUpdate } from './update.mjs';
import { register as registerReopen } from './reopen.mjs';
import { register as registerLink } from './link.mjs';
import { register as registerChatMark } from './chat-mark.mjs';
import { register as registerComputer } from './computer.mjs';
import { register as registerPlanText } from './plan-text.mjs';
import { register as registerActing } from './acting.mjs';
import { register as registerAutoUpdate } from './auto-update.mjs';
// D126's keep rule finds a chat's known goal in keep.mjs (job kg9). Named here only: this module does not load it (so
// nothing in it can stop the self-update loading) and nothing below calls it. Job kg4 wired it as command hooks in
// hooks.json (keep-hook.mjs, a process of its own), so `wired` is true.
export const KEEP_MODULE = Object.freeze({ file: './keep.mjs', wired: true });

export const register = (on, options) => {
  registerUpdate(on, options);
  // The newer features: nothing either does as it registers may stop the self-update, or the other, loading.
  try {
    registerReopen(on, options);
  } catch {
    // This chat has no way back.
  }
  try {
    registerLink(on, options);
  } catch {
    // This chat has no "no AIsle tools" strip; the skill's own line still says it.
  }
  try {
    registerChatMark(on, options);
  } catch {
    // This chat reads from its connection's mark, as every chat did before d23.
  }
  try {
    registerComputer(on, options);
  } catch {
    // This chat's posts name no computer, which the room takes as every post before D124.
  }
  try {
    // Before the guard below: the first registered is the outermost, so the guard reads the text and not the lines that name it.
    registerPlanText(on, options);
  } catch {
    // This chat's assistant types a plan's text out, as every one did before ff1: the room refuses the lines that name one.
  }
  try {
    registerActing(on, options);
  } catch {
    // No folder here acts on its own: without the yes the plugin keeps, the mode never arms a computer.
  }
  try {
    registerAutoUpdate(on, options);
  } catch {
    // This computer is not asked; the self-update above keeps the plugin current by itself.
  }
};
