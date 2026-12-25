#!/usr/bin/env node
// The listening chat's half of the foreman (job cl6b; revise.md T16, D74). The foreman (scripts/foreman.mjs) holds no
// AIsle key: it writes each line it wants in the room to its outbox and reads the room from a file. The folder's
// listening chat is the one room client, through the connector, so this file is the bridge, run by hooks.json in two
// ways and only in a clone where a foreman has run (the shell first looks for .git/aisle-foreman):
//
//   wake   SessionStart and Stop, in the background (async, asyncRewake), in the folder's listening chat alone: it waits
//          for an outbox line not yet posted, then exits 2 with one line, which wakes the chat: post these lines with
//          post_message, exactly as written, each its own message, in order. Or, when the foreman waits on its own
//          claim and the room file does not hold the room whole up to it, call read_chat from a number it names.
//   after  PostToolUse of AIsle's tools, in that chat: a post the room took ("Posted as #<n>") marks each outbox line
//          it carried as posted, so no line is offered twice, and goes into the room file with its #seq; a read_chat
//          answer is merged into the room file by #seq. When the file then misses part of the room before the newest
//          number it knows, the hook's note asks for one read_chat with a since and a limit.
//
// The room file ({ v: 1, through, from, latest, messages }) is what the foreman reads at every tick. `through` is the
// highest #seq up to which the file holds every message from `from` on: a read with a since covers (since, last], and a
// post or a read that joins on at through + 1 moves it. The foreman decides a claim only once through reaches it, so
// an earlier Claim: by another computer that the chat had not read yet is always seen (the room is the lock).
// Read_chat with no since returns only what this chat has not read, and never its own posts (post_message moves its
// mark past them), which is why the posts are saved here too.
//
// Which chat listens, and in which room, is listen.sh's: the plugin's data folder holds folders/<id>/helper (the
// listening session) and folders/<id>/room ("<room id><tab><title>"); this file only reads them. Nothing here holds or
// sends a credential, and nothing reaches the network.
//
// Usage limits are never a reason here to hold a line or a wake: a line waits only for a chat to post it.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync, realpathSync, statSync, unlinkSync, rmdirSync, appendFileSync } from 'node:fs';
import { join, dirname, resolve, isAbsolute } from 'node:path';
import { homedir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROOM_SAYS } from '../scripts/who-pays.mjs';

export const LINK_FILE = 'link.json';
/** A Claim: older than this is never posted: the foreman drops an unseen claim at 10 minutes (foreman.mjs VOID_MINUTES). */
export const CLAIM_POST_MINUTES = 10;
/** A Running: is posted only while it is its job's newest and younger than this (a newer one comes every 10 minutes). */
export const RUNNING_POST_MINUTES = 10;
/** A Done: or Stalled: waits this long for a chat to post it. */
export const DONE_POST_DAYS = 7;
/** The same lines are offered again at most this often, and after WAKES_UNANSWERED wakes not until they change. */
export const WAKE_EVERY_MINUTES = 2;
export const WAKES_UNANSWERED = 3;
/** The first read covers this many messages before the newest known, and so does a read past a longer gap. */
export const FIRST_READ = 100;
export const READ_LIMIT = 100;
/** The room file keeps the newest this many messages. */
export const ROOM_KEEP = 2000;
export const POLL_MS = 2000;
/** The listener writes its beat at every poll (listen.sh heartbeat); one this old means nothing listens in the chat. */
export const BEAT_STALE_MINUTES = 15;
/** The foreman's own lines (aisle/WORKER.md's forms): no other text but these and PAYS_FORM's is ever relayed to a chat as a line to post. */
export const LINE_FORM = /^(Slots|Claim|Running|Done|Stalled): [A-Za-z0-9][A-Za-z0-9._:#+ -]{0,200}$/;
/**
 * What the foreman says to a person of who pays (job wk1, foreman.mjs sayPaid): the one sentence that tells why nothing
 * starts, which nobody sees at night on its screen. Those sentences word for word, open only at a setting's name, a file, a
 * provider and a time: any program that may write in the clone's .git could put a line of its own there, for this chat to read.
 */
export const PAYS_FORM = new RegExp(`^Foreman [A-Za-z0-9][A-Za-z0-9._-]{0,31}: (?:${ROOM_SAYS.join('|')}|its screen says who pays for its workers)$`);
/**
 * Another sentence of a foreman gives way to a fixed one, with nothing of its own in it: the foreman runs from the clone and this file
 * from the installed plugin, so one of them can be of another version, and the room would hear nothing.
 */
const paysWords = (text) => (PAYS_FORM.test(text) ? text : text.replace(/^(Foreman [A-Za-z0-9][A-Za-z0-9._-]{0,31}: )[^]*$/, '$1its screen says who pays for its workers'));
/** It is offered this long, and one that names a time only until then: the foreman asks again before each job. */
export const PAYS_POST_HOURS = 12;
const MACHINE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const TOOL = /^mcp__(.+)__(post_message|read_chat)$/;

const int = (x) => (Number.isInteger(x) ? x : null);
const firstLine = (file) => { try { return readFileSync(file, 'utf8').split(/\r?\n/)[0].trim(); } catch { return ''; } };
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const sessionOf = (input) => String(input?.session_id ?? '').replace(/[^A-Za-z0-9-]/g, '');
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const alive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

// ---- 1. Where things are ------------------------------------------------------------------------------------------------

/** The plugin's data folder, as listen.sh names it. */
export const dataFolder = (env = process.env) => env.CLAUDE_PLUGIN_DATA || join(homedir(), '.aisle-plugin');

/** A folder → its clone's git common folder (a worktree's .git is a file naming it), read from files alone; '' if none. */
export function gitCommonDir(start) {
  let dir = resolve(String(start || '.'));
  for (let i = 0; i < 64; i++) {
    const g = join(dir, '.git');
    try {
      if (statSync(g).isDirectory()) return g;
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(g, 'utf8'));
      if (m) {
        const gd = resolve(dir, m[1]);
        const c = firstLine(join(gd, 'commondir'));
        return c ? resolve(gd, c) : gd;
      }
    } catch { /* no .git here */ }
    const up = dirname(dir);
    if (up === dir) return '';
    dir = up;
  }
  return '';
}

/** The foremen of a folder's clone: <common>/aisle-foreman/<machine>/link.json, which each writes at its start. */
export function foremanLinks(folder) {
  const common = gitCommonDir(folder);
  if (!common) return [];
  const base = join(common, 'aisle-foreman');
  let names = [];
  try { names = readdirSync(base); } catch { return []; }
  const out = [];
  for (const n of names.sort()) {
    if (!MACHINE.test(n)) continue;
    const j = readJson(join(base, n, LINK_FILE));
    if (!j || typeof j.outbox !== 'string' || typeof j.room !== 'string' || !isAbsolute(j.outbox) || !isAbsolute(j.room)) continue;
    out.push({ machine: n, pid: int(j.pid), outbox: j.outbox, room: j.room, repo: typeof j.repo === 'string' && isAbsolute(j.repo) ? j.repo : dirname(common) });
  }
  return out;
}

/**
 * A folder's path written one way: C: or /c/, either slash, any case, no slash at its end. The whole path, never the short
 * spelling listen.sh keys its notes by: that one leaves out every letter outside a-z, so two folders with names in Greek or
 * Japanese letters would be one here too (mission bugs, 2026-12-23, hunt "shell" 1).
 */
const spelled = (p) => String(p ?? '').replace(/[\\/]+/g, '/').replace(/^\/([A-Za-z])(?=\/|$)/, '$1:').replace(/(.)\/$/, '$1').toLowerCase();
/**
 * The plugin's notes of the folder `want` (spelled) → their paths. The watcher asks at every look, every 2 seconds, and a
 * computer may have hundreds of folders noted: what was found is kept for half a minute, while no folder came or went. One
 * that just came may still wait for its `path`, so nothing is kept in its first 10 seconds.
 */
const FOLDERS_KEPT_MS = 30_000;
const foldersKept = new Map();
function foldersOf(data, want) {
  const all = join(data, 'folders');
  let changed, names;
  try { changed = statSync(all).mtimeMs; } catch { return []; }
  const key = `${all}\n${want}`, had = foldersKept.get(key), now = Date.now();
  if (had && had.changed === changed && now - had.at < FOLDERS_KEPT_MS) return had.dirs;
  try { names = readdirSync(all); } catch { return []; }
  const dirs = names.filter((n) => /^[0-9a-f]{16}$/.test(n)).map((n) => join(all, n)).filter((dir) => spelled(firstLine(join(dir, 'path'))) === want);
  if (now - changed > 10_000) foldersKept.set(key, { changed, at: now, dirs }); else foldersKept.delete(key);
  return dirs;
}

/**
 * Whether this chat listens to the foreman's own room: the one its folder (the link's repo) listens to, by that folder's
 * notes. A chat of a worktree of the same clone may listen to another room: it was told to post the foreman's Claim: there,
 * and what it read went into the one file the foreman decides by, so another room's #2 took the place of the other computer's
 * Claim: #2 and both did the job (mission bugs, 2026-12-23). When the foreman's folder listens to none, any chat of the
 * clone serves it, as before. While no chat of its room is open its lines wait, and the foreman says that its claim is not
 * seen in the room.
 */
export function ofItsRoom(data, link, listener) {
  const want = spelled(link.repo);
  if (!want || !listener.roomId) return true;
  for (const dir of foldersOf(data, want)) {
    if (existsSync(join(dir, 'stopped'))) continue;
    const id = firstLine(join(dir, 'room')).split('\t')[0];
    if (/^[0-9a-f-]{36}$/.test(id)) return id.toLowerCase() === listener.roomId.toLowerCase();
  }
  return true;
}

/** The folder this session listens for (listen.sh's notes: helper is the listening session) → { id, roomId, roomTitle, beat } or null. */
export function listenerOf(data, sid) {
  if (!sid) return null;
  let names = [];
  try { names = readdirSync(join(data, 'folders')); } catch { return null; }
  for (const n of names) {
    if (!/^[0-9a-f]{16}$/.test(n)) continue;
    const dir = join(data, 'folders', n);
    if (firstLine(join(dir, 'helper')) !== sid || existsSync(join(dir, 'stopped'))) continue;
    const [id = '', title = ''] = (() => { try { return readFileSync(join(dir, 'room'), 'utf8').split(/\r?\n/)[0].split('\t'); } catch { return []; } })();
    const beat = Number(firstLine(join(dir, 'beat')));
    return { id: n, roomId: /^[0-9a-f-]{36}$/.test(id) ? id : '', roomTitle: title.trim(), beat: Number.isFinite(beat) && beat > 0 ? beat * 1000 : null };
  }
  return null;
}

/** Whether a tool's server is AIsle's: the hooks module lists them in servers-<session> (D161); none listed, any is. */
export function aisleServer(data, sid, server) {
  let list = '';
  try { list = readFileSync(join(data, `servers-${sid}`), 'utf8'); } catch { return true; }
  return list.includes(`|${server}|`);
}

/** Whether a tool call names the listening folder's room (no room named: the sign-in's one room). */
export function sameRoom(listener, room) {
  if (room === undefined || room === null || String(room).trim() === '') return true;
  const r = String(room).trim().toLowerCase();
  if (!listener.roomId && !listener.roomTitle) return true;
  return r === listener.roomId.toLowerCase() || r === listener.roomTitle.toLowerCase();
}

// ---- 2. The outbox and its marks ---------------------------------------------------------------------------------------

/** The foreman's outbox ({ at, text } a line) → [{ n, at, text }], n its line number, text as a chat may post it (paysWords); a line still
 * being written is skipped. */
export function outboxEntries(file) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  const out = [];
  text.split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    let j;
    try { j = JSON.parse(l); } catch { return; }
    const at = Date.parse(j?.at);
    if (typeof j?.text === 'string' && Number.isFinite(at)) out.push({ n: i + 1, at, text: paysWords(j.text) });
  });
  return out;
}

/** The lines already posted (<outbox>.posted, { n, seq, at } a line) → Map n → the #seq the room gave it. */
export function postedMarks(file) {
  const marks = new Map();
  let text = '';
  try { text = readFileSync(`${file}.posted`, 'utf8'); } catch { return marks; }
  for (const l of text.split('\n')) {
    try { const j = JSON.parse(l); if (Number.isInteger(j?.n)) marks.set(j.n, int(j.seq)); } catch { /* a line being written */ }
  }
  return marks;
}

const keyOf = (text) => {
  if (PAYS_FORM.test(text)) return 'Foreman';
  const m = /^(Running|Slots): (\S+)/.exec(text);
  return !m ? '' : m[1] === 'Slots' ? 'Slots' : `Running ${m[2]}`;
};

/**
 * The lines a chat should post now, in order: not posted, in the foreman's own forms, and still worth saying. A Claim:
 * only within CLAIM_POST_MINUTES (a later one would hold the job with no worker); a Running: only its job's newest, within
 * RUNNING_POST_MINUTES; a Slots: only the newest, and only while its foreman runs (live); a Done: or Stalled: for days. Of
 * the sentences that say why no worker starts, only the newest, for PAYS_POST_HOURS.
 */
export function pendingLines(entries, marks, { now = Date.now(), live = true } = {}) {
  const newest = new Map();
  for (const e of entries) { const k = keyOf(e.text); if (k) newest.set(k, e.n); }
  return entries.filter((e) => {
    if (marks.has(e.n)) return false;
    const age = now - e.at;
    if (PAYS_FORM.test(e.text)) {
      const until = / until (\d{4}-\d\d-\d\d) (\d\d:\d\d)Z/.exec(e.text);
      return newest.get('Foreman') === e.n && age < PAYS_POST_HOURS * 60 * MIN && !(until && Date.parse(`${until[1]}T${until[2]}:00Z`) <= now);
    }
    if (!LINE_FORM.test(e.text)) return false;
    const word = e.text.slice(0, e.text.indexOf(':'));
    if (word === 'Claim') return age < CLAIM_POST_MINUTES * MIN;
    if (word === 'Running') return age < RUNNING_POST_MINUTES * MIN && newest.get(keyOf(e.text)) === e.n;
    if (word === 'Slots') return live && newest.get('Slots') === e.n;
    return age < DONE_POST_DAYS * DAY;
  });
}

/**
 * A post the room took (#seq) → each outbox line it carried, whole, marked posted: the newest unmarked of that text, the
 * one pendingLines offers (an older one is a Claim: dropped and made again, or a Slots: from before a restart).
 * The read and the append happen under a lock of their own (<outbox>.posted.lock), held only for them: a post's hook that
 * could not have the outbox lock marks here while a slow holder marks the same text, and each must see the other's mark,
 * or both mark one line and an older one of that text is offered again (b17 review R5). Not had in its tries (one a
 * killed hook left), the mark is appended all the same: a mark is never lost, at worst one line is offered twice.
 */
export function markPosted(file, body, seq, now = Date.now()) {
  let n = null;
  const mark = () => { n = markPostedNow(file, body, seq, now); return n; };
  withLock(`${file}.posted`, mark, { onBusy: mark });
  return n ?? mark();
}

function markPostedNow(file, body, seq, now) {
  const entries = outboxEntries(file);
  const marks = postedMarks(file);
  const out = [];
  for (const line of String(body ?? '').split(/\r?\n/).map((l) => l.trimEnd())) {
    const e = entries.findLast((x) => x.text === line && !marks.has(x.n));
    if (!e) continue;
    marks.set(e.n, seq);
    out.push(JSON.stringify({ n: e.n, seq, at: new Date(now).toISOString() }));
  }
  if (out.length) appendMarks(`${file}.posted`, out);
  return out.length;
}

/**
 * Marks added on lines of their own, also after one that a stop or a full disk tore: on one line with it neither was read, and
 * the line was posted a second time (mission bugs, 2026-12-23). Tried again for a second while another program holds the file.
 */
function appendMarks(file, marks) {
  for (let i = 0; ; i++) {
    try {
      let torn = false;
      try { const b = readFileSync(file); torn = b.length > 0 && b.at(-1) !== 10; } catch (e) { if (e?.code !== 'ENOENT') throw e; }
      appendFileSync(file, `${torn ? '\n' : ''}${marks.join('\n')}\n`);
      return;
    } catch (e) {
      if (!['EBUSY', 'EPERM', 'EACCES'].includes(e?.code) || i >= 20) throw e;
      pause(50);
    }
  }
}

// ---- 3. The room file ---------------------------------------------------------------------------------------------------

const emptyRoom = () => ({ v: 1, through: null, from: null, latest: null, messages: [] });

/** The room file → { v, through, from, latest, messages }; anything else (none yet, a person's text) → an empty one. */
export function readRoom(file) {
  const j = readJson(file);
  if (!j || j.v !== 1 || !Array.isArray(j.messages)) return emptyRoom();
  return { v: 1, through: int(j.through), from: int(j.from), latest: int(j.latest), messages: j.messages.filter((m) => Number.isInteger(m?.seq)) };
}

/**
 * Files and locks go by unlinkSync and rmdirSync, never by rmSync (job su5): on Windows, rmSync of Node 24.12.0 reports no error
 * and leaves the thing in place when its path has a letter outside plain ASCII. In a home folder named José every lock then
 * stayed, and the next hook waited its 5 seconds and did nothing (measured on such a Node, 2026-12-23; 24.17.0 has it repaired).
 */
const unlinkIfThere = (file) => { try { unlinkSync(file); } catch (e) { if (e?.code !== 'ENOENT') throw e; } };
/** A lock folder with what is in it: its owner file. */
const removeLock = (lock) => {
  try {
    for (const name of readdirSync(lock)) unlinkIfThere(join(lock, name));
    rmdirSync(lock);
  } catch (e) { if (e?.code !== 'ENOENT') throw e; }
};

/** Written whole and then renamed, so the foreman reads the file before or after, never half of it. */
export function writeRoom(file, room) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(room)}\n`);
  for (let i = 0; ; i++) {
    try { renameSync(tmp, file); return; } catch (e) {
      // Windows: the foreman may hold the file open for a moment.
      if (i >= 20) { unlinkIfThere(tmp); throw e; }
      pause(50);
    }
  }
}

/** Messages into the room by #seq (a newer copy wins); through moves over every #seq held in a row after it. */
function merge(room, list) {
  const by = new Map(room.messages.map((m) => [m.seq, m]));
  for (const m of list) if (Number.isInteger(m?.seq)) by.set(m.seq, m);
  room.messages = [...by.values()].sort((a, b) => a.seq - b.seq).slice(-ROOM_KEEP);
  const top = room.messages.at(-1)?.seq ?? null;
  if (top !== null) room.latest = Math.max(room.latest ?? top, top);
  if (room.through !== null) {
    const have = new Set(room.messages.map((m) => m.seq));
    while (have.has(room.through + 1)) room.through++;
  }
  const oldest = room.messages[0]?.seq;
  if (room.from !== null && oldest !== undefined && oldest > room.from) room.from = oldest;
  return room;
}

/** A post the room took, by this chat: its own #seq and body (read_chat with no since never returns it). */
export function mergePost(room, { seq, body, at = Date.now(), author = 'this computer\'s listening chat' }) {
  return merge(room, [{ seq, createdAt: new Date(at).toISOString(), author, authorKind: 'agent', body: String(body ?? '') }]);
}

/**
 * A read_chat answer: its messages, the since it was asked with (null for none), the "(<n> more after this" count, and the
 * "Messages: <n> total" of an empty answer. With a since, (since, last] is whole: the first such read, or one past a gap,
 * starts the stretch there (from, through); otherwise through moves to last when the read joins on. An empty answer
 * reads as one from the room's last message (total) when its since is past it, and never moves through past it: a
 * message posted between the room's read and its count is not read.
 */
export function mergeRead(room, messages, { since = null, more = 0, total = null } = {}) {
  merge(room, messages);
  const last = messages.reduce((x, m) => (Number.isInteger(m?.seq) && m.seq > x ? m.seq : x), -1);
  if (Number.isInteger(since)) {
    const start = last >= 0 ? since : Math.min(since, total ?? since);
    const end = last >= 0 ? last : start;
    if (room.through === null || start > room.through) { room.from = start + 1; room.through = end; }
    else room.through = Math.max(room.through, end);
    merge(room, []);
  }
  const known = Math.max(last >= 0 ? last + (more || 0) : -1, total ?? -1);
  if (known >= 0) room.latest = Math.max(room.latest ?? known, known);
  return room;
}

/** The since the foreman's file needs read from, or null: the first stretch, a gap, or what a read left "more after". */
export function sinceWanted(room) {
  if (room.latest === null) return null;
  if (room.through === null || room.latest - room.through > FIRST_READ) return Math.max(0, room.latest - FIRST_READ);
  return room.latest > room.through ? room.through : null;
}

/** A tool's answer as text: Claude Code gives an MCP answer as content blocks; a string or { content } is taken too. */
export function answerText(response) {
  if (typeof response === 'string') return response;
  const blocks = Array.isArray(response) ? response : Array.isArray(response?.content) ? response.content : [];
  return blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
}

// read_chat's text, as the room renders it (engine/aisle/chat.mjs renderTranscript and its HEADER_LINE): a header
// `#<n> <author>[ (agent)][ [role: …]][ [you]| [your user]] · <YYYY-MM-DD HH:MM>Z:`, then each line of the text after
// "> " (">" alone for an empty one). The plugin cannot reach engine/, so the form is read here; the test renders with the
// engine and reads back with this.
const HEADER = /^#(\d{1,12}) ([^[\]\n]+?)( \[role: [^[\]\n]*\])?( \[you\]| \[your user\])? · (\d{4}-\d\d-\d\d) (\d\d:\d\d)Z:$/;
const SUFFIXES = [' (no longer in this room)', ' (deleted account)', ' (agent)'];

/** read_chat's text → [{ seq, createdAt, author, authorKind, own, body }]: the author's name alone, "(agent)" as its kind, own: true where the room marks it [your user]. */
export function readChatMessages(text) {
  const out = [];
  let cur = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const h = HEADER.exec(line);
    if (h) {
      let author = h[2];
      let agent = false;
      for (const s of SUFFIXES) if (author.endsWith(s)) { if (s === ' (agent)') agent = true; author = author.slice(0, -s.length); }
      if (author.startsWith('"')) { try { const a = JSON.parse(author); if (typeof a === 'string') author = a; } catch { /* as written */ } }
      cur = { seq: Number(h[1]), createdAt: `${h[5]}T${h[6]}:00.000Z`, author, authorKind: agent ? 'agent' : 'person', ...(h[4] === ' [your user]' ? { own: true } : {}), lines: [] };
      out.push(cur);
    } else if (cur && (line === '>' || line.startsWith('> '))) cur.lines.push(line === '>' ? '' : line.slice(2));
    else if (line.trim()) cur = null;
  }
  return out.map(({ lines, ...m }) => ({ ...m, body: lines.join('\n') }));
}

/**
 * The numbers an answer says: a post's "Posted as #<n>", a read's "(<n> more after this" and "Messages: <n> total", each
 * from a line of the answer's own: a message's lines start with "> ", so what a message quotes is never taken.
 */
export function answerFacts(text) {
  const t = String(text ?? '');
  const posted = /^Posted as #(\d+)\./m.exec(t);
  const more = /^\((\d+) more after this\. Call read_chat again\.\)$/m.exec(t);
  const total = /^(?:No messages after #\d+\. |No new messages\. )?Messages: (\d+) total/m.exec(t);
  return { posted: posted ? Number(posted[1]) : null, more: more ? Number(more[1]) : 0, total: total ? Number(total[1]) : /^No messages yet\./m.test(t) ? 0 : null };
}

// ---- 4. The words a chat is given ---------------------------------------------------------------------------------------

const roomArg = (listener) => (listener?.roomId ? ` (room "${listener.roomId}")` : '');

/** The wake for lines to post: one line, each foreman line in backticks, in order. */
export function postWords(link, listener, lines) {
  return `AIsle: this computer's foreman (${link.machine}) has ${lines.length} line(s) for the room. Post each with post_message${roomArg(listener)}, `
    + `exactly as written, each its own message, in this order, nothing added: ${lines.map((e) => `\`${e.text}\``).join(' then ')}. `
    + 'Post nothing else for it, and tell your user only if a post is refused. After a post the plugin may ask for one read_chat; do that read too.';
}

/** The ask for a read: from the watcher's wake, or the note after a post or a read. */
export function readWords(link, listener, since, { note = false } = {}) {
  return `AIsle: ${note ? `saved for this computer's foreman (${link.machine}). Now c` : `this computer's foreman (${link.machine}) waits on the room. C`}all read_chat${roomArg(listener)} `
    + `with since ${since} and limit ${READ_LIMIT}, and again from where it ends while it says there are more. `
    + 'The plugin saves what it returns for the foreman. Tell your user nothing about it.';
}

// ---- 5. The two hooks ---------------------------------------------------------------------------------------------------

/** How many times a hook tries the outbox lock, 50 ms apart, before it gives up (5 seconds). */
export const LOCK_TRIES = 100;
/**
 * How many times a hook tries the lock after EPERM or EACCES, which Windows gives for a moment while another hook removes the
 * lock folder (a quarter of a second at 50 ms): a permission that stays denied gives up after these, not after LOCK_TRIES
 * (b17 review R7: a read-only folder cost 5 s a lock, past the hook's 15 s timeout with two links).
 */
export const DENIED_TRIES = 5;
/**
 * A lock beside a link's outbox, so two hooks of one chat (a post and a read at once) never lose each other's write. → fn's
 * value, or null when the lock was not had in LOCK_TRIES tries, or in DENIED_TRIES after EPERM or EACCES (b17 review R2
 * finding 5, R7): fn never runs without it (onBusy,
 * when given, runs once instead, for a write that is safe without a lock: an append, b17 review R4), and
 * only a lock this call made, its owner file still its own, is removed (one broken as stale and taken by another is not).
 */
export function withLock(file, fn, { tries = LOCK_TRIES, waitMs = 50, staleMs = 30_000, onBusy = null, mkdir = mkdirSync } = {}) {
  const lock = `${file}.lock`;
  const owner = join(lock, 'owner');
  const me = `${process.pid}-${randomBytes(4).toString('hex')}`;
  let mine = false;
  let denied = 0;
  for (let i = 0; i < tries && !mine; i++) {
    try {
      mkdir(lock);
      mine = true;
    } catch (e) {
      // EPERM and EACCES: Windows gives these for a moment while another hook removes the lock folder, so they are tried
      // again (b17 review R5), but only DENIED_TRIES times: a permission that stays denied must not cost the hook all
      // LOCK_TRIES (R7). It then counts as busy, so onBusy runs and an append the folder still allows is made. Any other
      // code but EEXIST: no folder for it, and nothing this hook can write there either.
      if (e?.code === 'EPERM' || e?.code === 'EACCES') { if (++denied >= DENIED_TRIES) break; }
      else if (e?.code !== 'EEXIST') return null;
      try { if (Date.now() - statSync(lock).mtimeMs > staleMs) removeLock(lock); } catch { /* gone */ }
      if (i + 1 < tries) pause(waitMs);
    }
  }
  if (!mine) {
    try { onBusy?.(); } catch { /* a hook never fails for the lock */ }
    return null;
  }
  let signed = false;
  try { writeFileSync(owner, me); signed = true; } catch { /* the lock folder alone holds it */ }
  try {
    return fn();
  } finally {
    // Signed: removed only while the owner file is still this call's. Unsigned (its write failed): as before, removed.
    if (!signed || firstLine(owner) === me) removeLock(lock);
  }
}

/**
 * PostToolUse of AIsle's tools: a post the room took marks its outbox lines and joins the room file; a read joins the
 * room file. → { context }: one note asking for a read when the file misses part of the room and a foreman runs.
 */
export function afterTool(input, { env = process.env, now = Date.now() } = {}) {
  const t = TOOL.exec(String(input?.tool_name ?? ''));
  if (!t) return { context: '' };
  const sid = sessionOf(input);
  const data = dataFolder(env);
  const listener = listenerOf(data, sid);
  if (!listener || !aisleServer(data, sid, t[1]) || !sameRoom(listener, input?.tool_input?.room)) return { context: '' };
  const links = foremanLinks(env.CLAUDE_PROJECT_DIR || input?.cwd || '').filter((l) => ofItsRoom(data, l, listener));
  if (!links.length) return { context: '' };
  const text = answerText(input?.tool_response);
  const facts = answerFacts(text);
  const notes = [];
  for (const link of links) {
    const since = withLock(link.outbox, () => {
      const room = readRoom(link.room);
      if (t[2] === 'post_message') {
        if (facts.posted === null) return null;
        const body = String(input?.tool_input?.body ?? '');
        markPosted(link.outbox, body, facts.posted, now);
        mergePost(room, { seq: facts.posted, body, at: now });
      } else {
        const asked = input?.tool_input?.since;
        mergeRead(room, readChatMessages(text), { since: Number.isInteger(asked) ? asked : null, more: facts.more, total: facts.total });
      }
      writeRoom(link.room, room);
      return alive(link.pid) ? sinceWanted(room) : null;
    }, {
      // The lock is not had in 5 seconds (one a killed hook left stays until it is 30 seconds old): the room file is left for
      // a later read, but the mark a post earns is an append, safe without the lock, so its line is never offered again and
      // posted twice (b17 review R4).
      onBusy: t[2] === 'post_message' && facts.posted !== null
        ? () => { markPosted(link.outbox, String(input?.tool_input?.body ?? ''), facts.posted, now); }
        : null,
    });
    if (since !== null) notes.push(readWords(link, listener, since, { note: true }));
  }
  return { context: notes.join('\n') };
}

/**
 * What a link wakes its chat for now → the line, or '': lines to post first; else, while the foreman runs, a read when
 * the file holds no stretch yet or the foreman's claim posted in the last 10 minutes is past what it holds whole. The
 * same lines wake at most every WAKE_EVERY_MINUTES, and WAKES_UNANSWERED times, until they change.
 */
export function wakeFor(link, listener, now = Date.now()) {
  const entries = outboxEntries(link.outbox);
  const marks = postedMarks(link.outbox);
  const live = alive(link.pid);
  const pending = pendingLines(entries, marks, { now, live });
  let since = null;
  if (!pending.length && live) {
    const room = readRoom(link.room);
    const waiting = room.through === null || entries.some((e) => e.text.startsWith('Claim: ') && marks.get(e.n) > room.through && now - e.at < CLAIM_POST_MINUTES * MIN);
    if (waiting) since = sinceWanted(room);
  }
  const sig = pending.length ? `post ${pending.map((e) => e.n).join(',')}` : since !== null ? `read ${since}` : '';
  if (!sig) return '';
  const file = `${link.outbox}.wake`;
  const was = readJson(file) || {};
  const same = was.sig === sig;
  if (same && (was.count >= WAKES_UNANSWERED || now - was.at < WAKE_EVERY_MINUTES * MIN)) return '';
  writeFileSync(file, `${JSON.stringify({ sig, count: same ? was.count + 1 : 1, at: now })}\n`);
  return pending.length ? postWords(link, listener, pending) : readWords(link, listener, since);
}

/**
 * SessionStart and Stop, in the background: in the listening chat alone, wait for a wake (→ { code: 2, line }), or end
 * quietly (→ { code: 0 }) when a newer watcher of this chat starts, the chat stops listening, its listener's beat is
 * old, or maxMs passes. One watcher per chat: the newest writes its mark beside the foremen's folders.
 */
export async function watchOutbox(input, { env = process.env, now = () => Date.now(), pollMs = POLL_MS, maxMs = Infinity, startWaitMs = 15_000 } = {}) {
  const sid = sessionOf(input);
  const folder = env.CLAUDE_PROJECT_DIR || input?.cwd || '';
  const common = gitCommonDir(folder);
  if (!sid || !common || !existsSync(join(common, 'aisle-foreman'))) return { code: 0, line: '' };
  const data = dataFolder(env);
  const sleep = (ms) => new Promise((d) => setTimeout(d, ms));
  const t0 = Date.now();
  // At a chat's start listen.sh may write its helper note a moment after this hook starts.
  let listener = listenerOf(data, sid);
  while (!listener && Date.now() - t0 < Math.min(startWaitMs, maxMs)) { await sleep(Math.min(pollMs, 1000)); listener = listenerOf(data, sid); }
  if (!listener) return { code: 0, line: '' };
  const mark = join(common, 'aisle-foreman', `wake-${sid}.pid`);
  const me = `${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(mark, me);
  ownMark = { mark, me };
  try {
    // Its own listener note, read at every look: a chat that no longer listens (or a data folder gone) ends it at once.
    const helper = join(data, 'folders', listener.id, 'helper');
    let looked = Date.now();
    for (;;) {
      if (firstLine(mark) !== me || firstLine(helper) !== sid) return { code: 0, line: '' };
      if (Date.now() - looked >= 30_000) {
        looked = Date.now();
        const l = listenerOf(data, sid);
        if (!l || l.id !== listener.id) return { code: 0, line: '' };
        if (Date.now() - t0 > 2 * MIN && l.beat !== null && Date.now() - l.beat > BEAT_STALE_MINUTES * MIN) return { code: 0, line: '' };
        listener = l;
      }
      for (const link of foremanLinks(folder)) {
        if (!ofItsRoom(data, link, listener)) continue;
        const line = wakeFor(link, listener, now());
        if (line) return { code: 2, line };
      }
      if (Date.now() - t0 >= maxMs) return { code: 0, line: '' };
      await sleep(pollMs);
    }
  } finally {
    dropOwnMark();
  }
}

/** This process's wake mark, { mark, me }, while a watcher runs; removed when it ends, and only while it is still its own. */
let ownMark = null;
/** Removes the wake mark this watcher wrote, if no newer watcher of the chat wrote its own over it (b17 review R2 finding 6). */
export function dropOwnMark() {
  const m = ownMark;
  ownMark = null;
  try { if (m && firstLine(m.mark) === m.me) unlinkIfThere(m.mark); } catch { /* left for the next watcher */ }
}

/** The hook's input on stdin, read for at most `ms`: a stdin left open must never hold the hook. */
async function readInput(ms = 3000) {
  const chunks = [];
  const reading = (async () => { for await (const c of process.stdin) chunks.push(c); })().catch(() => {});
  await Promise.race([reading, new Promise((d) => setTimeout(d, ms).unref())]);
  try { process.stdin.destroy(); } catch { /* closed */ }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
}

// The main check as sleep.mjs makes it: by the real path, in any case.
const realPath = (p) => { let r; try { r = realpathSync(p); } catch { r = resolve(p); } return process.platform === 'win32' ? r.toLowerCase() : r; };
const isMain = Boolean(process.argv[1]) && realPath(process.argv[1]) === realPath(fileURLToPath(import.meta.url));
if (isMain) {
  const mode = process.argv[2];
  // Ended from outside (the chat closed): its wake mark goes with it, when still its own.
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(s, () => { dropOwnMark(); process.exit(0); });
  const input = await readInput();
  let code = 0;
  try {
    if (mode === 'after') {
      const r = afterTool(input);
      if (r.context) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: r.context } }));
    } else if (mode === 'wake') {
      const r = await watchOutbox(input);
      if (r.code === 2) { process.stderr.write(`${r.line}\n`); code = 2; }
    }
  } catch { code = 0; }
  process.exit(code);
}
