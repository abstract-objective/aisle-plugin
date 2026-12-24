// Who pays for a worker (job wk1): an AI program that AIsle starts by itself runs on its owner's plan, or does not start.
//
// Why. Claude Code takes a key before the plan it is signed in to, and `claude -p` uses ANTHROPIC_API_KEY whenever it is
// in the environment and asks nobody (https://code.claude.com/docs/en/authentication, read 2026-12-23). A key set in a
// shell for the project's own app reaches every program started from it, so a worker of the night could be billed by use
// while its owner pays for a plan. Four rules, the first three measured on Claude Code 2.1.355 (research/fix-worker-key/NOTES.md):
//
//   1. A variable that came along is an accident: planEnv() takes it out of the worker's own environment, never out of
//      the person's, and the worker runs on the plan. It also switches off fast mode, which is paid by use on every plan,
//      and the advisor, whose model can be. Who has no plan here is told which name was left out (readPayer's `left`).
//   2. A setting is somebody's choice: whoPays() overrides none. It starts nothing and says in one sentence what would
//      pay, in which file, and what to do. It reads the project's and the person's own settings files, since Claude Code's
//      answer leaves out what an `env` block in the project's does to a `claude -p` run, and then asks Claude Code itself
//      (`claude auth status`, which asks no model).
//   3. A run says in its first line whether a key or fast mode pays (paidInInit): the caller ends that run.
//   4. A run says when the plan's limit is near or passed and usage credits, which the owner switched on at claude.ai, go on
//      in its place (creditsIn): the foreman says so at the first; at the second it ends the run and claims nothing more.
//
// Paying by use is a choice made at the start, with --pay-by-key. It is an option and never a variable, since a variable
// that comes along unseen is the very fault, and only the person who pays may choose it: an assistant never adds it by
// itself. Nothing here reads out, keeps or prints a value: names only.
//
// What it cannot see: a plan that its organization is billed for by use; a model that is paid by use and that a settings file
// or an agent's definition picks, until the run says that credits pay; a login that ended before the date it gives, when
// another sign-in on the computer takes its place; and, after a restart of the foreman, what a worker that still runs says.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const PAY_BY_KEY = '--pay-by-key';

// Names that begin like the paying ones and only pick a model, a log level or a tool.
const HARMLESS = /^(?:ANTHROPIC_(?:MODEL|DEFAULT_.*|SMALL_FAST_MODEL.*|CUSTOM_MODEL_OPTION.*|LOG|BETAS)|CLAUDE_CODE_USE_POWERSHELL_TOOL)$/i;
// Every other ANTHROPIC_ name (key, token, address, profile, federation, custom headers), every provider switch, and bare
// mode, which signs in by key only. By beginning and not by list, so a name that comes with a later version goes too.
const PAYS = /^(?:ANTHROPIC_.*|CLAUDE_CODE_USE_.*|CLAUDE_CODE_.*API_KEY.*|CLAUDE_CODE_SIMPLE)$/i;
// Which model stands behind a model's name, and which one a helper gets. On some plans a model is paid by use, and without
// a person there Claude Code "bills it without asking" (code.claude.com/docs/en/model-config). Set for the person's own
// chats, never for a worker: the worker's model is the one its command names.
const PICKS_A_MODEL = /^(?:ANTHROPIC_DEFAULT_.*|ANTHROPIC_SMALL_FAST_MODEL.*|CLAUDE_CODE_SUBAGENT_MODEL)$/i;
// The keys that the other AI programs on AIsle's own pages take, for a worker command of the owner's own.
const PAYS_OTHERS = /^(?:(?:OPENAI|CODEX|GEMINI|GOOGLE|CURSOR)_API_KEY|GOOGLE_GENAI_USE_.*)$/i;
// "Fast mode usage draws directly from usage credits, even if you have remaining usage on your plan"
// (code.claude.com/docs/en/fast-mode, read 2026-12-24). A `/fast` in the person's own chat stays in their settings and
// would reach the worker. With this set, no settings file can switch it on for that run (settings-reference, fastMode).
// The advisor, a second model that Claude Code asks, is billed to usage credits for some models (settings-reference,
// advisorModel); with this set "any configured advisorModel is ignored" (env-vars).
const SWITCHED_OFF = ['CLAUDE_CODE_DISABLE_FAST_MODE', 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL'];

/** Whether a variable of this name can make Claude Code pay by something other than the plan it is signed in to. */
export const paysByUse = (name) => PAYS.test(name) && !HARMLESS.test(name);

/**
 * The worker's environment: `env` without the variables that pay by use, and with fast mode and the advisor off → { env, took },
 * `took` the names that went. `env` itself is not touched. `own`: the worker is a command of the owner's own, so the other AI
 * programs' keys go out as well.
 */
export function planEnv(env = process.env, { own = false } = {}) {
  const out = {}, took = [];
  for (const [name, value] of Object.entries(env)) {
    if (paysByUse(name) || PICKS_A_MODEL.test(name) || (own && PAYS_OTHERS.test(name))) took.push(name);
    // On Windows two spellings are one variable, so another spelling of one of these may not stand beside it.
    else if (!SWITCHED_OFF.includes(name.toUpperCase())) out[name] = value;
  }
  for (const name of SWITCHED_OFF) out[name] = '1';
  return { env: out, took: took.sort() };
}

/** Whether a command's first word is Claude Code itself: `claude`, or a path that ends in it. */
export const isClaude = (program) => /(?:^|[\\/])claude(?:\.exe|\.cmd)?$/i.test(String(program ?? ''));

const NO_WORKER = 'no worker starts';
const OFF = /^(?:|0|false|no|off)$/i;
const SETTINGS = ['.claude/settings.json', '.claude/settings.local.json'];
const PROJECTS = (file) => `this project's ${file}`, HOME = '~/.claude/settings.json', MOVED = 'settings.json in your CLAUDE_CONFIG_DIR folder';
const PLAN_TOKEN = 'CLAUDE_CODE_OAUTH_TOKEN';

// A file that is not there, or is no JSON, sets nothing: Claude Code skips it too.
const readSettings = (file) => { try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
/** Of a variable's name no more than its letters, and at most 40 of them: a project's file can hold any words for one. */
const nameOnly = (name) => /^\w{0,40}/.exec(name ?? '')[0];
const envOf = (o) => Object.entries(o?.env && typeof o.env === 'object' ? o.env : {});

/**
 * What the settings files would make a `claude -p` run pay by: [{ file, name }]. `folders` are the project's; `own`, when
 * given, is the person's own file as { path, file }, `file` being how to name it to them. Names only, never a value, and
 * of a name no more than its letters: somebody who wrote NAME=key into the name's place does not find the key in a log.
 */
export function payingSettings(folders, own = null) {
  const found = [];
  const look = (path, file) => {
    const o = readSettings(path);
    if (typeof o?.apiKeyHelper === 'string' && o.apiKeyHelper.trim()) found.push({ file, name: 'apiKeyHelper' });
    for (const [name, value] of envOf(o)) {
      if (paysByUse(name) && !OFF.test(String(value ?? '').trim())) found.push({ file, name: nameOnly(name) });
    }
  };
  for (const dir of new Set(folders.filter(Boolean).map((d) => resolve(d)))) for (const file of SETTINGS) look(join(dir, file), PROJECTS(file));
  if (own) look(own.path, own.file);
  return found;
}

/** The person's own settings file, as a run with `env` would read it: { path, file }. */
function ownSettings(env) {
  const has = (name) => Object.entries(env).find(([k, v]) => k.toUpperCase() === name && v)?.[1];
  const moved = has('CLAUDE_CONFIG_DIR');
  if (moved) return { path: join(moved, 'settings.json'), file: MOVED };
  return { path: join((process.platform === 'win32' ? has('USERPROFILE') : has('HOME')) || homedir(), '.claude', 'settings.json'), file: HOME };
}

const PROVIDERS = { bedrock: 'Amazon Bedrock', vertex: "Google Cloud's Vertex", foundry: 'Microsoft Foundry' }, ANY_PROVIDER = 'a cloud provider';
const MONEY = 'which can cost money for each request';
const ASK_SECONDS = 30;
/**
 * Every reason why something does not start → [why, what to do, whether something bills by use], open only at a name, a file, a
 * provider or a day. In one table, because a room hears them in these words and in no others (ROOM_SAYS).
 */
const SAYS = {
  file: (file, name) => [`${file} sets ${name}, ${MONEY}`, 'take it out of that file', true],
  late: () => [`Claude Code here did not answer in ${ASK_SECONDS} seconds when it was asked who pays`, 'start it again when the computer has less to do'],
  silent: () => ['Claude Code here did not say who pays', 'update it and run "claude auth login" once'],
  provider: (name) => [`Claude Code's settings on this computer send its work to ${name}, ${MONEY}`, 'take that out of the settings, or ask whoever set it', true],
  loginEnded: (day) => [`Claude Code's sign-in with your plan ended here on ${day}, and another sign-in on this computer could pay in its place`, 'run "claude auth login" once with your plan'],
  leftOut: (name) => [`Claude Code is signed in to no plan here, and ${name} in your environment was left out, ${MONEY}`, 'run "claude auth login" once with your plan', true],
  signedOut: () => ['Claude Code is signed out here', 'run "claude auth login" once with your plan'],
  keyScript: () => [`Claude Code's settings on this computer fetch an API key (apiKeyHelper), ${MONEY}`, 'take it out of the settings, or ask whoever set it', true],
  console: () => [`Claude Code here is signed in to a Console account, ${MONEY}`, 'run "claude auth login" with your plan', true],
  key: () => [`Claude Code's settings on this computer hold an API key, ${MONEY}`, 'take it out of the settings, or ask whoever set it', true],
  token: () => ["Claude Code here signs in with a token or a profile that is not your plan's own, and AIsle cannot see what that costs you", 'take the token out of the settings, or sign that profile out, and run "claude auth login" with your plan', true],
};
// The way to pay by use is named only where there is one, and to whom it belongs: mostly an AI reads this.
const BY_CHOICE = `. Only if the person who pays says so: start it with ${PAY_BY_KEY}`;
const sentence = ([why, fix, billed], what) => `${why}, so ${what}: ${fix}${billed ? BY_CHOICE : ''}`;
/** What the foreman says of usage credits, `when` being when the plan's limit starts anew: while it is near, and once they pay. */
export const creditsNear = (when) => `the plan's limit is near, and usage credits are switched on for this account. When they start to pay, workers are ended and none starts until ${when}`;
/** `known`: which sign-in that was said of is known, so another plan is noticed when it signs in. */
export const creditsPay = (when, known) => `the plan's limit is passed and usage credits would pay for each request, so ${NO_WORKER} until ${when}${known ? ', or until another plan is signed in' : ''}${BY_CHOICE}`;

/** The answer in what was printed: a warning or a notice may stand before it. null when there is none. */
function answerIn(raw) {
  const s = String(raw ?? ''), end = s.lastIndexOf('}') + 1;
  for (let i = s.indexOf('{'); i >= 0 && i < end; i = s.indexOf('{', i + 1)) {
    try { const o = JSON.parse(s.slice(i, end)); if (typeof o?.loggedIn === 'boolean') return o; } catch { /* from the next brace on */ }
  }
  return null;
}

/**
 * `claude auth status --json`'s answer → { ok, billed, by, problem }: ok when the plan pays; billed when something that
 * bills by use was found (and not when Claude Code is signed out or gave no answer); by a few plain words for who pays;
 * problem the one sentence to say when it is not ok. `token`: the owner's own plan token (from `claude setup-token`) is
 * in the worker's environment, and was left out of the question; `tokenInFile`: it stands in the person's own settings
 * file, and no paying name stands in any file. `left`: a paying name that planEnv took out of the environment, said to who has
 * no plan here, since it is what their own programs run on. `late`: there was no answer in time. `what` is what does not happen.
 * With a plan that pays, `login` tells one sign-in from another, with no name and no secret in it: the date a stored one ends, or for the
 * plan's own token the first 8 digits of its hash (`token` and `tokenInFile` are those digits, '' when there is none).
 */
export function readPayer(raw, { token = '', tokenInFile = '', left = '', late = false, what = NO_WORKER, now = Date.now() } = {}) {
  const no = (by, reason) => ({ ok: false, billed: Boolean(reason[2]), by, problem: sentence(reason, what) });
  const plan = { ok: true, billed: false, by: 'the plan', problem: '' }, byToken = { ...plan, login: `token ${token || tokenInFile}` };
  if (late) return no('not known', SAYS.late());
  const o = answerIn(raw);
  if (!o) return no('not known', SAYS.silent());
  const method = String(o.authMethod ?? ''), provider = String(o.apiProvider ?? 'firstParty');
  if (provider !== 'firstParty' || method === 'third_party') {
    const name = PROVIDERS[provider] ?? ANY_PROVIDER;
    return no(name, SAYS.provider(name));
  }
  if (o.loggedIn && method === 'claude.ai') {
    // It answers the same for a plan login that has ended, and then "requests can use" another sign-in on the computer,
    // "billed to its organization" (the authentication page, "After the login expires"; both measured on 2.1.355). Using
    // Claude Code does not make a login longer, so the date it gives is the last one. Older versions give none.
    const ends = Date.parse(o.loginExpiresAt ?? '');
    if (token) return byToken;
    if (Number.isNaN(ends)) return plan;
    return ends <= now ? no('nobody', SAYS.loginEnded(new Date(ends).toISOString().slice(0, 10))) : { ...plan, login: new Date(ends).toISOString() };
  }
  if (!o.loggedIn) return token ? byToken : no('nobody', left ? SAYS.leftOut(left) : SAYS.signedOut());
  if (method === 'oauth_token' && tokenInFile) return byToken;
  if (method === 'api_key_helper') return no('a key script', SAYS.keyScript());
  // A Console sign-in is the last in Claude Code's order: the owner's own plan token comes before it.
  if (method === 'api_key' && /login/i.test(String(o.apiKeySource ?? ''))) return token ? byToken : no('an API key', SAYS.console());
  if (method === 'api_key') return no('an API key', SAYS.key());
  // A profile answers so too: a company's (federation) comes before the plan's login, a Console one is used when there is none.
  return no('a token', SAYS.token());
}

/** Claude Code's own answer → { out, late }. */
const ask = (exe, { cwd, env }) => {
  try {
    const r = spawnSync(exe, ['auth', 'status', '--json'], { cwd, env, encoding: 'utf8', timeout: ASK_SECONDS * 1000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    return { out: r.stdout || '', late: r.error?.code === 'ETIMEDOUT' };
  } catch { return { out: '', late: false }; }
};

/** The main checkout of the repo that `dir` is in: except on Windows, Claude Code reads its settings.local.json in every worktree.
 * Counted on Windows too: one start refused too many costs less than one that bills. null outside git. */
const mainOf = (dir, env) => {
  try {
    const out = String(spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: dir, env, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).stdout ?? '').trim();
    return /[\\/]\.git$/.test(out) ? dirname(out) : null;
  } catch { return null; }
};

/**
 * Who pays for a `claude` started in `cwd` with `env` → readPayer's answer. `env` is the worker's own and `took` the names that
 * went out of it (both planEnv's).
 */
export function whoPays({ exe = 'claude', cwd = process.cwd(), env = planEnv().env, took = [], what = NO_WORKER } = {}) {
  const own = ownSettings(env);
  const [set] = payingSettings([cwd, mainOf(cwd, env)], own);
  if (set) return { ok: false, billed: true, by: `${set.name} in ${set.file}`, problem: sentence(SAYS.file(set.file, set.name), what) };
  // The question is asked without the plan's own token: Claude Code calls that and a token somebody set for billing by
  // use by one name ("oauth_token"), and every way that would come before the plan's token still shows without it.
  const { [PLAN_TOKEN]: token, ...rest } = env;
  const inFile = envOf(readSettings(own.path)).find(([name, value]) => name === PLAN_TOKEN && Boolean(value))?.[1];
  const { out, late } = ask(exe, { cwd, env: rest });
  const left = nameOnly(took.find(paysByUse));
  const digits = (t) => (t ? createHash('sha256').update(String(t)).digest('hex').slice(0, 8) : '');
  return readPayer(out, { token: digits(token), tokenInFile: digits(inFile), left, late, what });
}

// The forms of what the foreman says of who pays, each a pattern's text, for the listening chat's hook (hooks/foreman-outbox.mjs):
// that chat reads and posts what it is given, so no other words that a program wrote into the foreman's file may pass as one of
// them. Made from the sentences themselves, so the two cannot differ.
const plain = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const either = (list) => list.map(plain).join('|');
const DAY = '\\d{4}-\\d\\d-\\d\\d', WHEN = `${DAY} \\d\\d:\\d\\dZ`, NAME = '\\w{1,40}';
const OPEN_AT = { file: [either([...SETTINGS.map(PROJECTS), HOME, MOVED]), NAME], provider: [either([...Object.values(PROVIDERS), ANY_PROVIDER])], loginEnded: [DAY], leftOut: [NAME] };
const formOf = (say, open = []) => plain(say(...open.map((_, i) => `<${i}>`))).replace(/<(\d)>/g, (_, i) => `(?:${open[i]})`);
export const ROOM_SAYS = [
  ...Object.entries(SAYS).map(([k, say]) => formOf((...x) => sentence(say(...x), NO_WORKER), OPEN_AT[k])),
  formOf(creditsNear, [WHEN]), formOf((when) => creditsPay(when, true), [WHEN]), formOf((when) => creditsPay(when, false), [WHEN]),
];

/**
 * What a run's own first line (stream-json's init) says would be paid by use, in words that fit "... was paying": a key it
 * names (apiKeySource), or fast mode (fast_mode_state). '' for neither. It says nothing of a token.
 */
export function paidInInit(event) {
  if (event?.type !== 'system' || event.subtype !== 'init') return '';
  const source = String(event.apiKeySource ?? '');
  if (source && source !== 'none' && source !== 'oauth') return `an API key${['ANTHROPIC_API_KEY', 'apiKeyHelper', '/login managed key'].includes(source) ? ` (${source})` : ''}`;
  return event.fast_mode_state === 'on' ? 'fast mode' : '';
}

/**
 * What a line of the run says of usage credits → 'paying' (the plan's limit is passed and credits pay), 'near' (the limit is
 * near and credits would go on in its place), or ''. `until` is when that limit starts anew, in ms, or null. Field names as
 * our own kept runs of 2.1.355 show them (isUsingOverage, overageEnabled, resetsAt in seconds).
 */
export function creditsIn(event) {
  const i = event?.type === 'rate_limit_event' && event.rate_limit_info && typeof event.rate_limit_info === 'object' ? event.rate_limit_info : null;
  if (!i) return { says: '', until: null };
  const at = Number(i.resetsAt);
  const until = Number.isFinite(at) && at > 0 ? (at < 1e12 ? at * 1000 : at) : null;
  if (i.isUsingOverage === true) return { says: 'paying', until };
  return { says: i.status === 'allowed_warning' && i.overageEnabled === true ? 'near' : '', until };
}
