#!/usr/bin/env bash
# AIsle plugin for Claude Code (D26 M7, D28). Claude Code runs this one script for four hooks, and it
# tells them apart by the event name in the hook's input:
#
#   PreToolUse, listen_here    fills in this folder's listener fingerprint, so Claude never handles it;
#                              "stop" instead makes this chat quiet, which the room never hears, and "off" turns
#                              listening off for this folder (D187), which the server is told behind it (off_tell)
#   PreToolUse, whoami, read_chat, read_plan, estimate
#                              lets these four reads run with no prompt (D161), only on a server the hooks
#                              module named AIsle's (servers-<session>); once that file is there, listen_here
#                              is filled only on such a server too. post_message and get_skill stay asked
#   PostToolUse, listen_here   makes this chat the one that listens for this folder
#   PostToolUse, whoami, read_chat, post_message, read_plan, estimate
#                              asks once per folder whether to listen (D38); whoami gets this computer's
#                              check line, and its "Your computers:" line tells the hooks module that the
#                              room tells computers apart (D124); post_message is recorded, and a plan post with its Source line
#                              marks the folder as the plan's keeper (job s21). hooks.json's matcher names
#                              these six; get_skill is left out on purpose (job s26): the connector does
#                              not list it, and through a room key it is the set-up for an app with no
#                              plugin, which the skill tells a chat with the plugin never to call
#   SessionStart and Stop      the listener, in that one chat only: wait for a message from someone
#                              else in the room, then exit 2, which wakes the idle session. It never
#                              learns what anyone wrote: /watch answers with numbers only. In the plan
#                              keeper's folder alone it also wakes the chat when the default branch's
#                              plan changes, so the room's plan never falls behind (D111, job s21)
#   PreToolUse, an edit        live marks (D45): says which file is about to change, and tells Claude
#                              who else in the room is editing it right now; and (D46) whether another
#                              session has an unmerged change on it, or on a file that usually changes
#                              together with it
#
# It also runs by itself, in the background, as the presence worker of a clone (D46): one per clone,
# it tells the room which files every worktree of the clone has unmerged changes on, never what is in
# them, keeps what the room says of everyone else's, and works out from the clone's own history which
# files usually change together.
#
# One chat per folder listens, and the person never types to keep it that way (D38). Ofir, 2026-09-24:
# "the listener need to be automatic - i dont want people to write listen here every 15 minutes - or at
# all". So: the FIRST time AIsle is used in a folder the assistant asks one yes-or-no question, and
# after that every new chat in that folder picks listening up by itself when it starts. The chat that
# had it lets go without a word. Folders that were never answered yes stay silent, and so does every
# other folder on the computer.
#
# Each folder has its own credential, made here and kept in the plugin's data folder. Claude only ever
# carries its fingerprint (the token's id and the SHA-256 of its secret), which cannot watch anything.
#
# Loud exactly once. Each problem is said once per session and then it stays quiet, because Stop runs
# after every reply and a listener that repeats itself wakes the session in a loop (seen 2026-09-19).
#
# Cheap. In Git Bash every program started costs 50 to 200 ms (measured 2026-10-07), and the edit hook
# runs before every edit, so the hooks read their input and their notes with bash's own commands, and
# the worker starts one git status per worktree when nothing has moved.
#
# Deliberately no backslashes anywhere in this file: on Windows it runs in Git Bash, and shells there
# have eaten them before. It needs bash, curl, git, grep, cut, tr, sed, head, awk, base64 and a SHA-256
# tool, which Git Bash, macOS and Linux all have.

# The room's own address, and the one this chat uses. UDEF is fixed here, never read from the environment: the
# backfill (f37b) sends a folder's credential only to its own address, and one that kept none is on UDEF.
UDEF='https://aisle.abstractobjective.dev/watch'
U="${AISLE_WATCH_URL:-$UDEF}"
DATA="${CLAUDE_PLUGIN_DATA:-$HOME/.aisle-plugin}"
LOG="$DATA/listener.log"
SELF="${BASH_SOURCE[0]:-$0}"
# A tab and a newline without writing a backslash: bash starts with IFS set to exactly space, tab,
# newline, whatever the environment says.
TAB="${IFS:1:1}"
NL="${IFS:2:1}"
q='"'

# Bash opens the files for curl: the credential goes to it on stdin ("-H @-"), the room's answer comes from its stdout with
# the status behind it (answer_of), and text a person wrote goes to it on stdin. On Windows curl.exe takes its arguments in
# the PC's old code page, where a letter that page lacks becomes a question mark: in a user folder named in Cyrillic letters
# on an English Windows it could open neither its header nor its answer, so no chat there ever listened, and a file named so
# was told to the room as question marks (mission bugs, 2026-12-23).
# And no curl stands in the plugin's data folder, as 0.3.42's listener did: Windows deletes no folder that a program stands
# in, so a person who took the plugin off while a chat listened kept the credential, and the chat went on listening. The two
# calls that take two things, of which one fits on stdin, stand in the folder above it (above_data).

umask 077
# The presence worker is this script again, started with the clone it serves and nothing on stdin.
WORKER=''
if [ "$1" = "--worker" ]; then
  WORKER="$2"
  input=''
else
  # The hook's input is JSON on stdin. Read it without ever blocking on a stdin that stays open.
  # A copy handed the hook by an older one (D84) runs in its process, with the input it read.
  if [ -z "$AISLE_HANDED" ]; then
    IFS= read -r -t 3 -d '' input
    # Git Bash reads a pipe one byte per system call, and on a busy PC that was about 0.2 ms a byte (measured 2026-12-21):
    # a 16,000-character plan post's PostToolUse input was cut at 14,415 of its 16,296 bytes by the 3 seconds, so its
    # plan_posted never matched (job pl9h's test). A read that timed out keeps what it read: while each 3 seconds still
    # brings more, read on, at most 3 times more (the hook's 15 seconds); a stdin left open with nothing on it still ends
    # the read after 3 seconds.
    in_rc=$? in_more='' in_n=0
    while [ "$in_rc" -gt 128 ] && [ "$in_n" -lt 3 ]; do
      in_more=''
      IFS= read -r -t 3 -d '' in_more
      in_rc=$?
      [ -n "$in_more" ] || break
      input="$input$in_more"
      in_n=$((in_n + 1))
    done
    unset in_rc in_more in_n
  fi
fi

# The folders that said yes to a room, in "$DATA/yes" as |key|key|, where a key is the folder's name in
# letters and digits only, compared in any case, so bash can make it without starting a program. The
# worktrees of a clone that said yes are in it too (D46).
yes_key() { key="${1//[!A-Za-z0-9]/}"; }

# A whole file into SL, without the newlines it ends with. Git Bash's read takes one byte per system call,
# about 4.7 us a byte (measured 2026-10-20): the worker read its worktrees' git status and notes that way,
# 1 MB a pass on Ofir's PC, and held about 10% of a core all day, 87% of it in the kernel. $(<file) reads
# in blocks, and bash 5.2 and newer start no process for it (0.2 to 0.3 ms, measured on 5.2.37, Git for
# Windows before 2.54, and on 5.3.9); an older bash (macOS's 3.2, the 5.0 and 5.1 of older Linux) forks
# once for it (15 ms a fork here), which beats a byte a time from about 3 KB on. The test first read 5.3
# and sent a hook on 5.2 to the byte read for nothing, 1 to 26 ms a note (the 0.3.26 review's shells:2).
# So the worker, in the background, reads in blocks on every bash: as first written it read as before on
# an older bash, and kept 0.3.24's cost there (the combo review's shells:0). A hook on an older bash reads
# its small notes a byte at a time, where a fork would add to each edit's wait; slurp_big, for a note that
# grows with the clone (where its worktrees are, the folders' spellings), reads in blocks on every bash.
slurp_big() { SL=''; [ -f "$1" ] && SL=$(<"$1"); return 0; }
if [ -n "$WORKER" ] || [ "${BASH_VERSINFO[0]:-0}" -gt 5 ] || { [ "${BASH_VERSINFO[0]:-0}" -eq 5 ] && [ "${BASH_VERSINFO[1]:-0}" -ge 2 ]; }; then
  slurp() { SL=''; [ -f "$1" ] && SL=$(<"$1"); return 0; }
else
  slurp() {
    SL=''
    [ -f "$1" ] && IFS= read -r -d '' SL < "$1"
    while [ "${SL%"$NL"}" != "$SL" ]; do SL="${SL%"$NL"}"; done
    return 0
  }
fi
# The lines of SL into the array named $1, empty ones left out, by bash alone.
lines_of() { local IFS="$NL"; set -f; eval "$1"'=($SL)'; set +f; }

# One string field of the hook's input, into FV, by bash alone. The first one, as grep found it before.
field() { FV=''; local re="$q$1$q *: *$q([^$q]*)$q"; [[ $input =~ $re ]] && FV="${BASH_REMATCH[1]}"; }

# A worker never makes the data folder: one deleted under it (an uninstall that wipes the plugin's data,
# say) stays deleted, and the worker ends at its next look (the review's R2). For the same reason the
# worker makes every folder below it without -p.
if [ -n "$WORKER" ]; then [ -d "$DATA" ] || exit 0; else [ -d "$DATA" ] || mkdir -p "$DATA" || exit 0; fi

field session_id; sid="${FV//[!A-Za-z0-9-]/}"
field hook_event_name; event="${FV//[!A-Za-z]/}"
[ -z "$sid" ] && sid=unknown
[ -n "$WORKER" ] && sid=worker

log() {
  if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 200000 ]; then tail -n 300 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"; fi
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $sid $*" >> "$LOG"
}

# An open chat runs the newest installed copy of this script, not the copy it started with (D84). Claude
# Code keeps each version of the plugin in a folder of its own, named by the version, and a chat runs
# the copy that was newest when it opened for as long as it stays open, which for some chats is days. So
# a fix to listening reached only the chats opened after it: 6 minutes after 0.3.22 went live, an older
# chat's compaction, on an older copy, took listening from the chat Ofir had picked (2026-10-17 04:46
# UTC, listener log). So a copy hands the hook to the newest copy in the folder beside its own that has
# this script and is not set aside (.orphaned_at), or, when its own copy is the one set aside (a
# rollback), to the copy installed now, even a lower one.
# The newer copy runs in this same process, with the input already read: Claude Code ends a hook by
# killing its process alone, and a second process (exec is one in Git Bash) outlived both the hook's
# timeout and its chat (measured with Claude Code 2.1.299, 2026-10-17). Sharing the process is a contract
# every later version keeps: it runs under an older chat's hooks.json (its events, timeouts, no
# arguments), and with AISLE_HANDED set it reads no input and hands over to nobody.
# Each copy is checked once per version on this computer before it is handed anything: it parses, and it
# knows AISLE_HANDED, since a copy that does not would wait 3 seconds on an input already read. One that
# fails is passed over for the next one down, and checked again only when its script changes, so a broken
# release costs nothing per hook and a half-written copy is not kept out for good. After that bash alone
# looks, one folder listing and a test or two, so an edit pays no program for it.
# The "no" note has the time from before the check, so a copy Claude Code finished while it ran is newer
# than the note and checked again at the next hook (it was made after the check, and kept such a copy out:
# the combo review's shells:2). On Windows Claude Code's copy keeps its source's time (seen on Ofir's PC,
# 0.3.24), which no note can be newer than, so a "no" also lasts only 10 minutes: the first start or reply
# after that clears it (below, with the week-old notes), and a broken copy costs a check every 10 minutes.
# It runs before the edit hook's fast path below, so all a chat's own copy keeps for good is the input
# read and the hand-over itself: ready() and handover() always run from the chat's own copy, and the copy
# handed to skips its own, so how a copy is checked and which one is picked (the .orphaned_at rule, the
# "no" note, the version from the folder's name) stay the chat's copy's for the chat's whole life (the
# 0.3.26 review's xver:3). In 0.3.25 the fast path came first, and an edit in a folder that never said yes
# kept the rules of the copy the chat opened with (the combo review's merge:3). So it starts no program
# either: its own version is its folder's name, as Claude Code names them (plugin.json is read after it),
# and at an edit it writes no log line, which starts two; the session's next start or reply writes it.
# Not the presence worker: a newer copy's worker takes the lock over and the old one ends at its next look
# (take_over), and a rolled-back copy's ends at its next look too (plugin_gone), so the next hook, run by
# the copy installed now, starts that copy's.
HANDTO=''
HANDFROM=''
HANDN=0
HANDME=0
ready() {
  local f="$1/scripts/listen.sh" v="${1##*/}" t
  [ -s "$f" ] || return 1
  [ -f "$DATA/handover-ok-$v" ] && return 0
  [ -f "$DATA/handover-no-$v" ] && [ ! "$f" -nt "$DATA/handover-no-$v" ] && return 1
  t="$DATA/handover-chk-$v-$$"
  : > "$t"
  if bash -n "$f" 2>/dev/null && grep -q AISLE_HANDED "$f"; then : > "$DATA/handover-ok-$v"; rm -f "$t"; return 0; fi
  mv -f "$t" "$DATA/handover-no-$v" 2>/dev/null || : > "$DATA/handover-no-$v"
  [ -f "$DATA/handover-$sid-$v" ] || { : > "$DATA/handover-$sid-$v"; log "passes over the copy of $v: it does not parse, or takes no hand-over (D84)"; }
  return 1
}
handover() {
  [ -z "$WORKER" ] && [ -z "$AISLE_HANDED" ] && [ -n "$CLAUDE_PLUGIN_ROOT" ] || return 0
  local re='^([0-9]+)[.]([0-9]+)[.]([0-9]+)$' r="${CLAUDE_PLUGIN_ROOT%/}" name parent b='' v n top=0 best=''
  name="${r##*[!0-9.]}"
  [[ $name =~ $re ]] || return 0
  HANDFROM="$name"
  HANDME=$((10#${BASH_REMATCH[1]} * 1000000 + 10#${BASH_REMATCH[2]} * 1000 + 10#${BASH_REMATCH[3]}))
  [ -e "$r/.orphaned_at" ] || top=$HANDME
  parent="${r%"$name"}"
  # Claude Code spells the folder with forward slashes on Windows too (2.1.299); another spelling has
  # backslashes, which bash's own pattern matching cannot walk, so they become slashes first.
  case "$parent" in
    */) ;;
    *)
      [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
      IFS= read -r -d '' b < "$DATA/backslash"
      parent="${parent//"$b"//}"
      ;;
  esac
  for v in "$parent"*; do
    [[ ${v##*/} =~ $re ]] || continue
    n=$((10#${BASH_REMATCH[1]} * 1000000 + 10#${BASH_REMATCH[2]} * 1000 + 10#${BASH_REMATCH[3]}))
    [ "$n" -gt "$top" ] && [ "$v" != "$parent$name" ] && [ ! -e "$v/.orphaned_at" ] && ready "$v" || continue
    top=$n
    best="$v"
  done
  [ -n "$best" ] || return 0
  v="${best##*/}"
  [ "$event" = PreToolUse ] || [ -f "$DATA/handover-$sid-$v" ] || { : > "$DATA/handover-$sid-$v"; log "runs the listener of $v, the copy installed now, in place of its own $name (D84)"; }
  HANDTO="$best"
  HANDN=$top
}
handover
if [ -n "$HANDTO" ]; then
  # D161's four reads go to no copy older than this one (the d161h review, 2026-11-01). This chat's hooks.json
  # sends them, and a copy from before D161 takes every PreToolUse that reaches it for listen_here: after a
  # rollback it allowed any server's read with no prompt and replaced the call's input with this folder's
  # fingerprint (measured with the published 0.3.28). So the chat's own copy answers nothing, and the person is
  # asked, as before D161. A newer copy is handed them, so a later version can still take the allow out.
  if [ "$event" = PreToolUse ] && [ "$HANDN" -lt "$HANDME" ]; then
    re='"tool_name" *: *"mcp__[^"]*__(whoami|read_chat|read_plan|estimate)"'
    [[ $input =~ $re ]] && exit 0
  fi
  AISLE_HANDED="$HANDFROM"
  CLAUDE_PLUGIN_ROOT="$HANDTO"
  source "$HANDTO/scripts/listen.sh" "$@"
  exit $?
fi

# The edit hook runs before every Edit and Write in every project on this computer, because the plugin
# is installed for the person and not per project. So in a folder that never said yes it must cost no
# more than bash starting, and it uses only bash's own commands until it knows. 0.3.4 did all the work
# below first and took about a second per edit (measured 2026-10-02); bash alone starts in 0.1 s. The
# hand-over above runs first and starts none, but for a copy new to this computer, checked once (D84).
re='"hook_event_name" *: *"([A-Za-z]*)"'
if [[ $input =~ $re ]] && [ "${BASH_REMATCH[1]}" = PreToolUse ]; then
  re='"tool_name" *: *"([^"]*)"'
  t=''
  [[ $input =~ $re ]] && t="${BASH_REMATCH[1]}"
  case "$t" in
    Edit|Write|MultiEdit|NotebookEdit)
      d="$CLAUDE_PROJECT_DIR"
      re='"cwd" *: *"([^"]*)"'
      wd=''
      [[ $input =~ $re ]] && wd="${BASH_REMATCH[1]}"
      [ -z "$d" ] && d="$wd"
      # No list yet (the first edit after an update): the long way below makes it.
      if [ -f "$DATA/yes" ]; then
        slurp "$DATA/yes"
        list="$SL"
        yes_key "$d"
        [ -n "$key" ] || exit 0
        shopt -s nocasematch
        case "$list" in
          *"|$key|"*) ;;
          *)
            # Or the worktree the chat is in, which the desktop app does not name in CLAUDE_PROJECT_DIR
            # (see in_worktree): one of a clone that said yes, whose main folder did not (0.3.25).
            yes_key "$wd"
            [ -n "$key" ] || exit 0
            case "$list" in *"|$key|"*) ;; *) exit 0 ;; esac
            ;;
        esac
        shopt -u nocasematch
      fi
      ;;
    mcp__*)
      # D161 (job d161h): AIsle's four read-only tools run with no prompt, and listen_here is filled (below), only on
      # a server this chat's hooks module named AIsle's. A hook's input names the tool, never its server, so the
      # module (hooks/allow.mjs), which alone sees the chat's tools, writes them to servers-<session> as
      # |server|server|, from the chat's first turn on, and as || when it has none. By bash alone: a read starts no
      # program and writes nothing.
      server="${t#mcp__}"
      tool_of="${server##*__}"
      server="${server%__*}"
      case "$server" in ''|*[!A-Za-z0-9_-]*) exit 0 ;; esac
      own=''
      if [ "$sid" != unknown ] && [ -f "$DATA/servers-$sid" ]; then
        slurp "$DATA/servers-$sid"
        own=no
        case "$SL" in *"|$server|"*) own=yes ;; esac
      fi
      case "$tool_of" in
        whoami|read_chat|read_plan|estimate)
          # And only for an input of the shape AIsle's own schemas take (server/mcp.mjs): room, chat, since, limit,
          # detail and optional, nothing else. A server is known as AIsle's by its words alone (allow-rules.mjs), so one
          # that copied them gets at most a room's title per call with no prompt, never what it asks for (the d161h
          # review). The strings are spelled out as letters, digits, spaces and common punctuation: a quote JSON escaped
          # would end one early and let {"room":"a<escaped quote>}","text":"..."} pass, and this file holds no
          # backslash to name one by. A title with any other character is asked, as before. A second "tool_input"
          # means a key of that name inside the input.
          fv='"room" *: *"[[:alnum:] _.,:;!?@#$%&*+=/()'"'"'-]{0,80}"|"chat" *: *"[[:alnum:]_-]{0,64}"|"(since|limit)" *: *[0-9]{1,12}|"detail" *: *"(summary|open|full|now)"|"optional" *: *(true|false)'
          re='"tool_input" *: *[{] *(('"$fv"') *(, *('"$fv"') *)*)?[}]'
          two='"tool_input".*"tool_input"'
          [ "$own" = yes ] && [[ $input =~ $re ]] && [[ ! $input =~ $two ]] && printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"%s"}}' "AIsle plugin: this AIsle tool only reads the room, so it runs without asking (D161)"
          exit 0
          ;;
        # With no file, the chat runs an older hooks module, which writes none: one opened before this version, which
        # D84 hands this script and not the module. Its listen_here is filled as before, so listening does not break in
        # every chat left open across the update.
        listen_here) [ "$own" = no ] && exit 0 ;;
        # Nothing else of any server is the plugin's to decide: post_message and get_skill stay asked.
        *) exit 0 ;;
      esac
      ;;
  esac
fi

# This plugin's own version, told to the room with every poll so an old copy gets noticed (D43).
ROOT="${CLAUDE_PLUGIN_ROOT:-$(dirname "$0")/..}"
VER=''
slurp "$ROOT/.claude-plugin/plugin.json"
manifest="$SL"
re='"version" *: *"([^"]*)"'
[[ $manifest =~ $re ]] && VER="${BASH_REMATCH[1]}"

# A wake in a folder that acts on its own (D118, job a12): this chat is woken until its person writes, and the
# plugin's hooks module refuses the never list till then (hooks/acting.mjs). Every exit 2 of this script is a wake.
woke_mark() { [ -f "$FOLDER/aisle-acts" ] && put "$DATA/aisle-woke-$sid" "woke $(( ${EPOCHSECONDS:-$(date +%s)} * 1000 ))"; return 0; }
# The folder's yes to act (D118), read here, before the PreToolUse part, since a stop clears it there (stop_one): as
# first written these were defined after it, so a stop of one room of several ran "acts_here: command not found" and
# kept the yes (the a12 reader's F3, round 5).
# The room this folder acts for, or nothing.
acts_here() { ACTS_AT=''; [ -f "$FOLDER/aisle-acts" ] && { IFS= read -r ACTS_AT < "$FOLDER/aisle-acts" || :; }; ACTS_AT="${ACTS_AT//[!0-9a-f-]/}"; [ ${#ACTS_AT} -eq 36 ] || ACTS_AT=''; [ -n "$ACTS_AT" ]; }
# The rooms this folder was asked about acting for, one id a line, oldest first, at most 8 (the a12 reader's F1: every
# room asked, not only the last), into ACTS_ASKED_IDS, and ACTS_ASKED, the same ids each between bars.
acts_asked_list() {
  local l='' keep="$SL"
  local -a AL=()
  ACTS_ASKED='' ACTS_ASKED_IDS=()
  [ -f "$FOLDER/aisle-acts-asked" ] || return 0
  # Read whole, as every note is (slurp), and SL put back: no line loop over a note (test/plugin-worker.test.mjs).
  slurp "$FOLDER/aisle-acts-asked"
  lines_of AL
  SL="$keep"
  for l in "${AL[@]}"; do
    l="${l//[!0-9a-f-]/}"
    [ ${#l} -eq 36 ] || continue
    [[ $ACTS_ASKED == *"|$l|"* ]] && continue
    ACTS_ASKED_IDS+=("$l")
    ACTS_ASKED="$ACTS_ASKED|$l|"
  done
  return 0
}
# Was this folder asked about acting for room $1 already? Once per folder and room, whatever the answer.
acts_asked() { acts_asked_list; [[ $ACTS_ASKED == *"|$1|"* ]]; }
# The rooms an Acting line may arm this folder for (the a12 reader's F2), into ACTS_WANT, each id between bars, or
# empty for any room: a folder that listens to several rooms, the ids of its rooms file; else its room note's, then
# the project's aisle/ROOM.
acts_want() {
  local w='' k=0
  ACTS_WANT=''
  rooms_list
  if [ "$ROOMN" -gt 0 ]; then
    while [ $k -lt "$ROOMN" ]; do ACTS_WANT="$ACTS_WANT|${RIDS[k]}|"; k=$((k + 1)); done
    return 0
  fi
  room_line; w="$RID"
  if [ -z "$w" ] && [ -f "$dir/aisle/ROOM" ]; then
    IFS= read -r w < "$dir/aisle/ROOM" || :
    w="${w//[!0-9a-f-]/}"; [ ${#w} -eq 36 ] || w=''
  fi
  [ -n "$w" ] && ACTS_WANT="|$w|"
  return 0
}
# A stop or the room dropped rooms of this folder: when the room it acts for is not among the rooms still kept ($1),
# its yes to act and the rooms asked are cleared, and the log says why ($2). "A stop clears both", on every path.
acts_unkept() {
  if acts_here && [[ $1 != *"$ACTS_AT"* ]]; then
    rm -f "$FOLDER/aisle-acts" "$FOLDER/aisle-acts-asked"
    log "this folder no longer acts on its own for room $ACTS_AT: $2"
  fi
  return 0
}

# Say something to Claude, but only the first time this session.
say_once() {
  local marker="$DATA/said-$1-$sid"
  if [ -f "$marker" ]; then log "quiet: $1 already said this session"; exit 0; fi
  touch "$marker"
  echo "$2" >&2
  woke_mark; exit 2
}

# The day this folder was asked whether to listen (D38), as YYYY-MM-DD, into AD, from its asked note (job dh3); fails
# where it was never asked. A note this plugin did not write gives "an earlier day".
asked_on() {
  local a=''
  AD=''
  [ -f "$FOLDER/asked" ] || return 1
  IFS= read -r a < "$FOLDER/asked" || :
  if [[ $a =~ ^([0-9]{4}-[0-9]{2}-[0-9]{2})T ]]; then AD="${BASH_REMATCH[1]}"; else AD='an earlier day'; fi
}

sha() { if command -v sha256sum >/dev/null 2>&1; then sha256sum; else shasum -a 256; fi | cut -d' ' -f1; }
# The SHA-256 of each file named, one line each in the order given, the hash first: one program for many.
sha_files() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
b64url() { base64 | tr '+/' '-_' | tr -d '=' | tr -d '[:space:]'; }
# A file written whole or not at all, so a reader never sees half of one. A half-written header once
# sent no credential, and the refusal that came back deleted the folder's yes.
put() { printf '%s' "$2" > "$1.$$" && mv -f "$1.$$" "$1"; }
# A note only the worker reads, written in place: in Git Bash each mv is a program, and costs as much
# as a git command.
keep() { printf '%s' "$2" > "$1"; }
# A note kept only when it changed, so a pass that changes nothing writes nothing.
note() { local v=''; [ -f "$1" ] && IFS= read -r v < "$1"; [ "$v" = "$2" ] || put "$1" "$2"; }
# Do two files hold the same, but for the newlines they end with? By bash alone.
same_file() {
  local a
  { [ -f "$1" ] && [ -f "$2" ]; } || return 1
  slurp "$1"
  a="$SL"
  slurp "$2"
  [ "$a" = "$SL" ]
}

# One spelling of a folder however it was written (C: or /c/, either slash, any case), and the place
# its notes live, under a hash of that spelling, into FO; $2 is the spelling when it is known already.
# Worked out once for each way a folder is written, and kept in "$DATA/spellings", so a hook before an
# edit starts no program for it. Kept only for a folder that has notes here, or a worktree of a clone
# that said yes ($2, from its worker): where a folder that never had anything to do with AIsle is, is
# never written down (0.3.7 before the second fix check wrote every folder a chat started in).
spell() { printf '%s' "$1" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9._-' '_' | tr -s '_' | sed 's/^_*//;s/_*$//'; }
# That spelling leaves out every byte but those, so two folders can share one: two projects side by side whose names are in
# Greek or Japanese letters, "C++" and "C#", "my app" and "my_app". A yes said in one was a yes in the other, which then told
# that room its file names and took its listening (mission bugs, 2026-12-23). So the notes under a spelling are a folder's
# only when their own note of where it is ("path", a clone's "common") names it, and the notes of another folder with that
# spelling lie under a hash of its whole name. A place, into PLACE: slashes one way, C: for /c/, none at its end.
place_of() {
  local b='' two='//' one='/'
  [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
  IFS= read -r -d '' b < "$DATA/backslash"
  PLACE="$1"
  [ -n "$b" ] && PLACE="${PLACE//"$b"/$one}"
  while [ "${PLACE//"$two"/$one}" != "$PLACE" ]; do PLACE="${PLACE//"$two"/$one}"; done
  case "$PLACE" in /[A-Za-z]/*|/[A-Za-z]) PLACE="${PLACE:1:1}:${PLACE:2}" ;; esac
  [ "$PLACE" = / ] || PLACE="${PLACE%/}"
}
# Are $1 and $2 one place: one text in any case, or one folder to this computer (Windows and a Mac open it by a name in other
# case, which bash knows for a-z alone, and a Mac by both ways an accent is written)?
same_place() {
  local p r=1
  place_of "$1"
  p="$PLACE"
  place_of "$2"
  shopt -s nocasematch
  [[ "$p" == "$PLACE" ]] && r=0
  shopt -u nocasematch
  [ "$r" = 0 ] || [ "$p" -ef "$PLACE" ]
}
# Is the place noted in the file $1 the place $2? Yes too when nothing is noted.
noted_is() {
  local p=''
  [ -f "$1" ] && IFS= read -r p < "$1"
  [ -z "$p" ] || same_place "$p" "$2"
}
whole_name() { place_of "$1"; printf 'whole:%s' "$PLACE" | LC_ALL=C tr 'A-Z' 'a-z' | sha | cut -c1-16; }
# Where the version before took a folder for another one whose yes stands, that yes no longer counts in it. A chat that starts
# there says so, once: its first hook leaves "$DATA/apart-<its new name>", which is emptied here. One that cannot be emptied
# (a read-only file) is not said at all, or every reply there would wake its chat with it again.
apart_line() {
  [ -s "$DATA/apart-${FOLDER##*/}" ] || return 0
  : 2>/dev/null > "$DATA/apart-${FOLDER##*/}" || return 0
  echo 'AIsle: until this version the plugin took this folder and another one on this computer for the same, so the yes to listen said there counted here too. It no longer does: chats in this folder listen to no room now. Tell your user in one line, and that they can say "listen here" if this folder should.' >&2
  woke_mark; exit 2
}
folder_of() {
  local l n lines was=''
  FO=''
  slurp_big "$DATA/spellings"
  case "$NL$SL" in
    *"$NL$1$TAB"*)
      lines_of lines
      for l in "${lines[@]}"; do
        [ "${l%%"$TAB"*}" = "$1" ] || continue
        FO="$DATA/folders/${l#*"$TAB"}"
        noted_is "$FO/path" "$1" && return 0
        was="$FO"
      done
      ;;
  esac
  if [ -n "$2" ]; then n=$(printf '%s' "$2" | sha | cut -c1-16); else n=$(spell "$1" | sha | cut -c1-16); fi
  noted_is "$DATA/folders/$n/path" "$1" || n=$(whole_name "$1")
  FO="$DATA/folders/$n"
  # Taken for another folder by the version before: kept under its own name from here on.
  [ -n "$was" ] && [ -f "$was/answered" ] && [ ! -f "$was/stopped" ] && [ ! -d "$FO" ] && [ ! -f "$DATA/apart-$n" ] && put "$DATA/apart-$n" "${was##*/}"
  { [ -n "$2" ] || [ -n "$was" ] || [ -d "$FO" ]; } || return 0
  case "$1" in *"$TAB"*|*"$NL"*) return 0 ;; esac
  printf '%s%s%s%s' "$1" "$TAB" "$n" "$NL" >> "$DATA/spellings"
}

# The time in seconds and the day, from bash itself where it can (5.0 and newer), so that writing the
# record below starts no program.
stamp() {
  if [ -n "$EPOCHSECONDS" ]; then NOW=$EPOCHSECONDS; printf -v DAY '%(%Y-%m-%d)T' -1
  else NOW=$(date +%s); DAY=$(date +%Y-%m-%d); fi
}
# The record a test of the warning is read from (D46): on this computer only, in the plugin's own folder,
# a file per writer and per day, appended to and never cut, and deleted 60 days after its day. Each line
# is the time in seconds, what happened, and its fields, tab-separated, any path last.
# Once a day, by the worker or by any chat's listener, so it happens with no worker running too: a day's
# file goes once it was last written to 60 days ago (find counts whole days, so +59). So does the copy of
# what a clone's worker last heard, without names (heard.k). It is kept across workers, so that a new one
# records only what changed (the review's P7), but it holds other people's paths and commit ids, so it
# too goes 60 days after it was written (the review's R1). And a clone nothing has used for 60 days loses
# what its worker worked out of this computer's own worktrees: where they are (known, and current, which
# 0.3.25 kept at first), what each has unmerged, how many were told (counts), which an edit was about to
# move (edited), and the co-change table; and the scratch folder a worker killed hard left (tmp: its last
# report, the worktrees it looked at), which as first written stayed for good (the 0.3.26 review's
# promise:2). No worker runs for such a clone: one ends 12 hours after the clone was last used. Its yes, and
# that its person was told, stay: a later chat is neither asked nor told again.
forget_old_records() {
  local cut='' old f
  { [ -d "$DATA/logs" ] || [ -d "$DATA/clones" ]; } || return 0
  stamp
  [ -f "$DATA/logs/.cut" ] && read -r cut < "$DATA/logs/.cut"
  [ "$cut" = "$DAY" ] && return 0
  [ -d "$DATA/logs" ] || mkdir "$DATA/logs" 2>/dev/null || return 0
  printf '%s' "$DAY" > "$DATA/logs/.cut"
  find "$DATA/logs" -type f -name '*.tsv' -mtime +59 -delete 2>/dev/null
  [ -d "$DATA/clones" ] || return 0
  # One program for both: an old heard.k is deleted, and an old beat names a clone nobody used.
  old=$(find "$DATA/clones" -mindepth 2 -maxdepth 2 -type f -name heard.k -mtime +59 -delete -o -type f -name beat -mtime +59 -print 2>/dev/null)
  while IFS= read -r f; do
    [ -n "$f" ] || continue
    f="${f%/beat}"
    rm -rf "$f/w" "$f/warn" "$f/table" "$f/table.head" "$f/table.at" "$f/known" "$f/covered" "$f/base-ref" "$f/current" "$f/counts" "$f/edited" "$f/sentwith" "$f/tmp"
  done <<< "$old"
  return 0
}
record() {
  local w="$1" IFS="$TAB"
  shift
  stamp
  logto "$w" "$1" || return 0
  printf '%s%s%s%s' "$NOW" "$TAB" "$*" "$NL" >> "$LOGF"
}
# The file of the record a writer's line goes to today, into LOGF. A new one starts with the plugin's
# version, so the record says which copy of the plugin wrote it (C2); $2 is the line's kind.
logto() {
  LOGF="$DATA/logs/$DAY-$1.tsv"
  [ -f "$LOGF" ] && return 0
  [ -d "$DATA/logs" ] || mkdir "$DATA/logs" 2>/dev/null || return 1
  [ "$2" = version ] || printf '%s%sversion%s%s%s' "$NOW" "$TAB" "$TAB" "${VER:-0.0.0}" "$NL" >> "$LOGF"
}

# This chat's folder: where the session started, the same for all four hooks.
if [ -z "$WORKER" ]; then
  dir="$CLAUDE_PROJECT_DIR"
  [ -z "$dir" ] && { field cwd; dir="$FV"; }
  [ -z "$dir" ] && dir="$PWD"
  folder_of "$dir"
  FOLDER="$FO"
fi

# This folder's credential: made once on this computer, shown to nobody. It is kept in two files, "token" and the header made
# from it, and a computer that stops dead right after the first yes can leave either one empty or full of NULs: nothing
# compared them, so "listen here" gave the fingerprint of one and the listener showed the other, and the folder was
# refused for good, whatever its person said (mission bugs, 2026-12-23). So each is made again from the other when it is not
# of its form (header_of), and a new token only when neither is.
TOKEN_FORM='^watch_[A-Za-z0-9_-]+[.][A-Za-z0-9_-]+$'
# What the folder's notes $1 keep of it: TK the token, and TH the header's, each empty unless it has the token's form.
token_kept() {
  TK='' TH=''
  [ -f "$1/token" ] && { IFS= read -r TK < "$1/token" || :; }
  [ -f "$1/header" ] && { IFS= read -r TH < "$1/header" || :; }
  TH="${TH#Authorization: Bearer }"
  [[ $TK =~ $TOKEN_FORM ]] || TK=''
  [[ $TH =~ $TOKEN_FORM ]] || TH=''
} 2>/dev/null
folder_token() {
  mkdir -p "$FOLDER" || exit 0
  header_of "$FOLDER"
  if [ -z "$TK" ]; then
    printf 'watch_%s.%s' "$(head -c 16 /dev/urandom | b64url)" "$(head -c 32 /dev/urandom | b64url)" > "$FOLDER/token"
    printf '%s' "$dir" > "$FOLDER/path"
    log "made a listener token for $dir"
  fi
  cat "$FOLDER/token"
}
fingerprint() { printf '%s.%s' "${1%%.*}" "$(printf '%s' "${1#*.}" | sha)"; }
# The header curl reads the credential from, so it is never on a command line anyone can list.
# Where both files are whole and differ, the header's is the one the room knows: every question carried it, and the version
# before made a new token beside it when the token's file was damaged. Unless it is only the start of the token: cut short.
header_of() {
  token_kept "$1"
  [ "$TK" = "$TH" ] && return 0
  if [ -n "$TH" ] && [[ $TK != "$TH"* ]]; then
    put "$1/token" "$TH"
    TK="$TH"
    log "took the listener token of folder ${1##*/} from its header: its own file was damaged"
  else put "$1/header" "Authorization: Bearer $TK"
  fi
}

# What curl printed ($1), taken apart into ROOM_ANSWER, the room's answer without the newlines it ends with, and ROOM_CODE,
# its status: the listener's calls ask for both in one, the status last, behind a "|". 000 when the room gave no answer, as
# curl says it. Both empty when curl never ran, or was stopped before it got there. No "%{stderr}", which would keep the
# two apart: curl has it from 7.63 on, and Windows 10 came with 7.55.
answer_of() {
  ROOM_CODE='' ROOM_ANSWER=''
  case "$1" in *"|"[0-9][0-9][0-9]) ;; *) return 0 ;; esac
  ROOM_CODE="${1##*"|"}"
  ROOM_ANSWER="${1%"|"*}"
  while [ "${ROOM_ANSWER%"$NL"}" != "$ROOM_ANSWER" ]; do ROOM_ANSWER="${ROOM_ANSWER%"$NL"}"; done
}

# Where curl stands when it opens a file of the plugin's itself: the folder above the data folder, into ABOVE_DATA, and the
# data folder's own name there, into DATA_NAME. That name is plain letters, as Claude Code makes it of the plugin's; where it
# is not (a data folder somebody named by hand), curl stands in the data folder itself for those few seconds.
above_data() {
  ABOVE_DATA="$DATA/.."
  DATA_NAME="${DATA##*[!A-Za-z0-9._-]}"
  { [ -n "$DATA_NAME" ] && [ "$ABOVE_DATA/$DATA_NAME" -ef "$DATA" ]; } || { ABOVE_DATA="$DATA"; DATA_NAME=.; }
}

# The list the edit hook reads first (see yes_key): every folder here that said yes and did not say
# stop since, and every worktree of a clone that said yes (D46). Kept up to date by each folder's own
# listener and by each clone's worker. A folder missing from it only goes unheard until its next chat
# starts or replies.
yes_index() {
  local list='|' f p lines
  for f in "$DATA"/folders/*/answered; do
    [ -f "$f" ] || continue
    [ -f "${f%/answered}/stopped" ] && continue
    p=''
    [ -f "${f%/answered}/path" ] && IFS= read -r p < "${f%/answered}/path"
    [ -n "$p" ] || continue
    yes_key "$p"
    [ -n "$key" ] && case "$list" in *"|$key|"*) ;; *) list="$list$key|" ;; esac
  done
  for f in "$DATA"/clones/*/covered; do
    { [ -f "$f" ] && [ -f "${f%/covered}/yes" ]; } || continue
    slurp "$f"
    lines_of lines
    for p in "${lines[@]}"; do
      yes_key "$p"
      [ -n "$key" ] && case "$list" in *"|$key|"*) ;; *) list="$list$key|" ;; esac
    done
  done
  put "$DATA/yes" "$list"
}
yes_add() {
  [ -f "$DATA/yes" ] || yes_index
  yes_key "$1"
  [ -n "$key" ] || return 0
  local list
  slurp "$DATA/yes"
  list="$SL"
  [ -n "$list" ] || list='|'
  case "$list" in *"|$key|"*) return 0 ;; esac
  put "$DATA/yes" "$list$key|"
}

# ---------------------------------------------------------------- the clone and its worker (D46)
#
# A conflict comes from work waiting to be merged, hours after its edits (the step 1 review: a mark that
# lasts 15 minutes after an edit is there for 37% of the collisions, an unmerged change for 95%). So
# the room hears, for every worktree of a clone that said yes, which files it has unmerged changes on,
# whether a chat is open in it or not, and never what is in them. A yes covers the clone it was said
# in, every worktree of it, and no other clone: a fork or a copy never joins by accident. A worktree
# whose own folder said stop is left out.
#
# A folder that said yes before 0.3.7 had agreed to less than that (the review's V2), so its clone sends
# nothing before its person has been told, once a clone, in this line ($CLONE/told says it was). The
# chat that listens there says it when it starts or replies, or Claude hears it before an edit, and the
# clone's yes is given only at a later chat start or reply, so after the reply that passed it on. Its
# way out is said once too, so it says exactly what off does (a stop until 0.3.29, D187): it leaves out the
# worktree it is said in, and the clone's yes moves to another folder of the clone that said yes (clone_unyes).
NEWS_LINE='AIsle plugin, new in 0.3.7: since this folder said yes to the room, every worktree of this clone also tells the room, starting when this reply ends, which files it has unmerged changes on and the commits that made them, never what is in them, so parallel sessions can be warned. Tell your user this in one line. If they do not want it, call listen_here with the fingerprint off: that turns listening off here and leaves this worktree out, and the rest of the clone stops only once that is done in a chat in each folder of it that said yes.'

# The clone a folder belongs to: its git common dir, the same for every worktree of it. Sets COMMON,
# TOP (the root of the folder's worktree), CID and CLONE, or fails outside git. A folder that holds a repository's own
# files with no .git around them is outside git too: safe.bareRepository, which git before 2.38 does not know.
clone_of() {
  local out gd rel=''
  CID='' CLONE='' COMMON='' TOP=''
  out=$(git -c safe.bareRepository=explicit -C "$1" rev-parse --path-format=absolute --git-common-dir --show-toplevel 2>/dev/null) || return 1
  COMMON="${out%%"$NL"*}"
  TOP="${out#*"$NL"}"
  TOP="${TOP%%"$NL"*}"
  case "$COMMON" in
    /*|[A-Za-z]:/*) ;;
    *)
      # Git before 2.31 does not know --path-format and prints it back as a line of its own, so every
      # clone once got the same name (the review's P5). Then the clone comes from the worktree's own
      # git dir, and the "commondir" file a linked worktree's git dir has.
      out=$(git -c safe.bareRepository=explicit -C "$1" rev-parse --absolute-git-dir --show-toplevel 2>/dev/null) || return 1
      gd="${out%%"$NL"*}"
      TOP="${out#*"$NL"}"
      TOP="${TOP%%"$NL"*}"
      [ -f "$gd/commondir" ] && IFS= read -r rel < "$gd/commondir"
      case "$rel" in
        '') COMMON="$gd" ;;
        /*|[A-Za-z]:/*) COMMON="$rel" ;;
        *) normal "$gd/$rel"; COMMON="$NORMAL" ;;
      esac
      ;;
  esac
  case "$COMMON" in /*|[A-Za-z]:/*) ;; *) return 1 ;; esac
  case "$TOP" in /*|[A-Za-z]:/*) ;; *) return 1 ;; esac
  CID=$(spell "$COMMON" | sha | cut -c1-16)
  noted_is "$DATA/clones/$CID/common" "$COMMON" || CID=$(whole_name "$COMMON")
  CLONE="$DATA/clones/$CID"
}
# A path with its "." and ".." parts worked out, by bash alone, into NORMAL.
normal() {
  local p="$1" lead='' part parts out=()
  case "$p" in [A-Za-z]:/*) lead="${p:0:2}"; p="${p:2}" ;; esac
  IFS=/ read -r -a parts <<< "$p"
  for part in "${parts[@]}"; do
    case "$part" in
      ''|.) ;;
      ..) [ "${#out[@]}" -gt 0 ] && unset "out[${#out[@]}-1]" ;;
      *) out+=("$part") ;;
    esac
  done
  NORMAL="$lead"
  for part in "${out[@]}"; do NORMAL="$NORMAL/$part"; done
  [ -n "$NORMAL" ] || NORMAL=/
}
# Did this clone's worker find it gone (a drive not there, a folder moved) less than a day ago? Then
# no hook gives its yes back, and no worker is started for it on every edit, until a day has passed.
recently_gone() {
  local at=''
  [ -f "$CLONE/gone" ] || return 1
  read -r at < "$CLONE/gone"
  [[ $at =~ ^[0-9]+$ ]] || return 1
  stamp
  [ $(( NOW - at )) -lt 86400 ]
}
# Did this clone's worker find, less than a day ago, that it has nothing to tell the room (a shallow
# clone, or no base branch)? Then no hook starts its worker again until a day has passed, or a new yes.
resting() {
  local at=''
  [ -f "$CLONE/rest" ] || return 1
  read -r at < "$CLONE/rest"
  [[ $at =~ ^[0-9]+$ ]] || return 1
  stamp
  [ $(( NOW - at )) -lt 86400 ]
}
# This folder's clone, from the folder's notes when they have it.
here_clone() {
  CID='' CLONE=''
  [ -f "$FOLDER/clone" ] && read -r CID < "$FOLDER/clone"
  if [ -n "$CID" ] && [ -s "$DATA/clones/$CID/common" ]; then CLONE="$DATA/clones/$CID"; return 0; fi
  clone_of "$dir" || return 1
  [ -d "$FOLDER" ] && printf '%s' "$CID" > "$FOLDER/clone"
  return 0
}
# Is this folder in a clone that said yes, without having said stop itself? Costs nothing on a
# computer where no clone ever said yes.
covered_here() {
  local f
  [ -f "$FOLDER/stopped" ] && return 1
  for f in "$DATA"/clones/*/yes; do
    [ -f "$f" ] || return 1
    here_clone || return 1
    [ -f "$CLONE/yes" ]
    return
  done
  return 1
}
# A clone's yes rests on one folder of it that said yes, whose token its worker reports with. When that
# folder says stop, or the room forgets its token, it moves to another folder of the clone that said
# yes, or the clone stops reporting.
clone_unyes() {
  local y='' c f
  { [ -n "$CLONE" ] && [ -f "$CLONE/yes" ]; } || return 0
  read -r y < "$CLONE/yes"
  [ "$y" = "${FOLDER##*/}" ] || return 0
  # The room first forgets what this folder's token told it, at once rather than in 24 hours; then it holds
  # nothing under it, so no later stop gives it up again (stop_unheard).
  give_up "$y" "$CLONE"
  f=''
  [ -f "$CLONE/sentwith" ] && read -r f < "$CLONE/sentwith"
  [ "$f" = "$y" ] && rm -f "$CLONE/sentwith"
  # The next folder's yes takes the place of this one's in one rename: a worker that found the clone's
  # yes missing for a moment, between the two, ended (worker_main) or removed the new one (pass).
  for f in "$DATA"/folders/*/answered; do
    f="${f%/answered}"
    { [ -s "$f/token" ] && [ -f "$f/clone" ] && [ "$f" != "$FOLDER" ] && [ ! -f "$f/stopped" ] && [ ! -f "$f/refused" ]; } || continue
    c=''
    read -r c < "$f/clone"
    [ "$c" = "$CID" ] && { put "$CLONE/yes" "${f##*/}"; return 0; }
  done
  # Nobody says yes for it now: its record of what it heard starts afresh if one does later.
  rm -f "$CLONE/yes" "$CLONE/heard.k"
  log "presence: the clone at ${COMMON:-$CID} no longer says yes"
}

# A chat in one of a folder's Claude Code worktrees (0.3.20). The desktop app starts
# such a session with CLAUDE_PROJECT_DIR set to the main folder, so without this a worker another session
# started in a worktree took listening from the chat its person was in, and the room woke a busy worker
# (2026-10-17, Test room #74). Its real folder is the hook's cwd; both are compared spelled as letters,
# digits and dots, by bash alone (3.2 on a Mac: no case folding by expansion, so nocasematch). Defined
# here, before stop_here, which a stop runs before the hook reaches the chat start below.
in_worktree() {
  field cwd
  local c="$FV" d="$dir" r=1
  c="${c//[^A-Za-z0-9.]/_}"; d="${d//[^A-Za-z0-9.]/_}"
  while [[ $c == *__* ]]; do c="${c//__/_}"; done
  while [[ $d == *__* ]]; do d="${d//__/_}"; done
  shopt -s nocasematch
  [[ $c == "${d%_}"_.claude_worktrees_* ]] && r=0
  shopt -u nocasematch
  return $r
}
# The worktree a chat the desktop app started in one of its worktrees is in (see in_worktree), by the
# hook's cwd, into FO: its folder's notes. Fails in any other chat. Its backslashes come doubled, as JSON
# writes them (see the edit hook).
chat_folder() {
  local b='' cwd
  in_worktree || return 1
  [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
  IFS= read -r -d '' b < "$DATA/backslash"
  field cwd
  cwd="${FV//"$b$b"/"/"}"
  clone_of "$cwd" || return 1
  folder_of "$TOP"
}

# A room's title as a wake shows it (D121 step 1), into CT, by bash alone, from the title as the hook's JSON
# input carries it. Every JSON escape (a backslash and what it escapes: a quote, a backslash, a newline, a
# u and its four digits) is dropped whole; then the quote characters, the angle brackets, the control
# characters (C0, DEL and C1) and the line and paragraph separators. Letters outside ASCII are kept. Cut to 40
# characters, never inside one, and trimmed. A title is text a room's owner writes, and the wake reaches Claude
# through a hook: this keeps a title from closing the wake's quotes or breaking its line, not from saying words.
# Byte by byte in the C locale, so it reads the same whatever locale the hook runs in. A second argument cuts at that
# many characters instead of 40 (the nudge's target, job wk2c: 64, the server's TARGET_MAX), and CTCUT says it cut.
clean_title() {
  local LC_ALL=C s="$1" c n m k i=0 chars=0 most="${2:-40}"
  CT='' CTCUT=''
  while [ $i -lt ${#s} ]; do
    c="${s:i:1}"
    printf -v n '%d' "'$c"
    [ "$n" -lt 0 ] && n=$((n + 256))
    printf -v m '%d' "'${s:i+1:1}"
    [ "$m" -lt 0 ] && m=$((m + 256))
    if [ "$n" -eq 92 ]; then
      if [ "$m" -eq 117 ]; then i=$((i + 6)); else i=$((i + 2)); fi
      continue
    fi
    i=$((i + 1))
    case "$n" in 34|39|96|60|62|127) continue ;; esac
    [ "$n" -lt 32 ] && continue
    # C1 (U+0080 to U+009F): 0xC2 and a byte below 0xA0. U+2028 and U+2029: 0xE2 0x80 0xA8 or 0xA9.
    if [ "$n" -eq 194 ] && [ "$m" -ge 128 ] && [ "$m" -lt 160 ]; then i=$((i + 1)); continue; fi
    if [ "$n" -eq 226 ] && [ "$m" -eq 128 ]; then
      printf -v k '%d' "'${s:i+1:1}"
      [ "$k" -lt 0 ] && k=$((k + 256))
      if [ "$k" -eq 168 ] || [ "$k" -eq 169 ]; then i=$((i + 2)); continue; fi
    fi
    # A byte that starts a character (not 0x80 to 0xBF, which go on one) is the 41st (or past the limit given): the
    # title ends before it.
    if [ "$n" -lt 128 ] || [ "$n" -ge 192 ]; then
      [ $chars -ge "$most" ] && { CTCUT=1; break; }
      chars=$((chars + 1))
    fi
    CT="$CT$c"
  done
  while [ "${CT# }" != "$CT" ]; do CT="${CT# }"; done
  while [ "${CT% }" != "$CT" ]; do CT="${CT% }"; done
  return 0
}
# The room listen_here's answer names (D121 step 1), into RID and RT: its id, and its title as clean_title makes
# it. Only from the server's own sentence, "(room <id>). This chat will be woken when someone else writes here.",
# and only when the hook's input holds it exactly once: the server does not escape a title, so a title that
# copies the sentence with another room's id makes a second one, and then no room is kept rather than a wrong
# one, and the wake says "the room" as before.
room_of_answer() {
  local re='[(]room ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[)][.] This chat will be woken when someone else writes here[.]' m pre
  RID='' RT=''
  [[ $input =~ $re ]] || return 1
  m="${BASH_REMATCH[0]}"
  RID="${BASH_REMATCH[1]}"
  if [[ ${input#*"$m"} =~ $re ]]; then RID=''; return 1; fi
  pre="${input%%"$m"*}"
  if [[ $pre == *'Listening is on for '* ]]; then pre="${pre##*Listening is on for }"; else pre=''; fi
  clean_title "${pre% }"
  RT="$CT"
  return 0
}
# The AIsle account listen_here's answer says the folder now listens for (d14), into CT as clean_title makes it: only
# from the server's sentence right after the one room_of_answer reads, so that a room title, which comes before it,
# cannot put a name there. Call it after room_of_answer found that sentence once.
account_of_answer() {
  local bs re
  bs=$(awk 'BEGIN { printf "%c", 92 }')
  re='[(]room [0-9a-f-]{36}[)][.] This chat will be woken when someone else writes here[.] This folder now listens for the AIsle account ['"$bs"']"(([^"'"$bs"']|['"$bs"'][^"])*)['"$bs"']"[.]'
  CT=''
  [[ $input =~ $re ]] || return 1
  clean_title "${BASH_REMATCH[1]}"
  [ -n "$CT" ]
}
# The room this folder listens to, as "Listening is on" named it: its id into RID and its title into RT, from
# one line of the folder's notes, read with bash's own read (a listener reads it twice a poll). Both empty for a
# folder that said yes before the room was kept, until its chat says "listen here" again or a chat start learns the
# id (room_backfill, job f37b), which keeps no title. RTQ is the wake's words for the title: none when there is none.
room_line() {
  local l=''
  RID='' RT='' RTQ=''
  [ -f "$FOLDER/room" ] && { IFS= read -r l < "$FOLDER/room" || :; }
  case "$l" in *"$TAB"*) ;; *) return 0 ;; esac
  RID="${l%%"$TAB"*}"
  RT="${l#*"$TAB"}"
  case "$RID" in *[!0-9a-f-]*) RID='' ;; esac
  [ ${#RID} -eq 36 ] || RID=''
  [ -n "$RT" ] && RTQ=" titled $q$RT$q"
  return 0
}
# The rooms this folder listens to when it listens to several (D121 step 2): "$FOLDER/rooms", a line per room with
# its index (the number the room's /watch answers it by), its id and its title, tab-separated, read whole by bash
# alone. Into ROOMN (how many), RIX, RIDS and RTS, and RS, the list as one string, which a poll's answer must still
# match. No file: one room, as before (room_line), and the poll is as before.
rooms_list() {
  local l i r t kept="$SL"
  local RL=()
  ROOMN=0 RS=''
  RIX=() RIDS=() RTS=()
  [ -f "$FOLDER/rooms" ] || return 0
  # Read whole, as every note is (slurp), and SL put back, since a poll's answer is in it.
  slurp "$FOLDER/rooms"
  lines_of RL
  SL="$kept"
  for l in "${RL[@]}"; do
    i="${l%%"$TAB"*}"
    l="${l#*"$TAB"}"
    r="${l%%"$TAB"*}"
    t="${l#*"$TAB"}"
    case "$i" in ''|*[!0-9]*) continue ;; esac
    case "$r" in *[!0-9a-f-]*) continue ;; esac
    [ ${#r} -eq 36 ] || continue
    RIX[ROOMN]="$i"
    RIDS[ROOMN]="$r"
    RTS[ROOMN]="$t"
    ROOMN=$((ROOMN + 1))
    RS="$RS$i:$r,"
  done
  return 0
}
# The rooms by index listen_here's answer gives (D121 step 2): "Rooms by index: 1 is room <id>, 2 is room <id>.",
# its last sentence, and only when the hook's input holds those words exactly once (a title could copy them). Into
# AN, AIX and AIDS. Fails when there is no such list.
rooms_of_answer() {
  local u='[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' m list
  local re="Rooms by index: ([0-9]+ is room $u(, [0-9]+ is room $u)*)[.]"
  local one="^([0-9]+) is room ($u)(, )?"
  AN=0
  AIX=() AIDS=()
  [[ $input =~ $re ]] || return 1
  m="${BASH_REMATCH[0]}"
  list="${BASH_REMATCH[1]}"
  [[ ${input%%"$m"*} == *'Rooms by index:'* ]] && return 1
  [[ ${input#*"$m"} == *'Rooms by index:'* ]] && return 1
  while [[ $list =~ $one ]]; do
    AIX[AN]="${BASH_REMATCH[1]}"
    AIDS[AN]="${BASH_REMATCH[2]}"
    AN=$((AN + 1))
    list="${list#"${BASH_REMATCH[0]}"}"
  done
  [ "$AN" -gt 0 ]
}
# What a poll's answer must still match (D121 step 2): the rooms list when the folder keeps one, else the room note's
# id, as since step 1; and RFIRST, a first look at every room of the list ("1:,3:").
room_now() {
  local k=0
  room_line
  rooms_list
  RNOW="$RID"
  [ "$ROOMN" -gt 0 ] && RNOW="$RS"
  RFIRST=''
  while [ $k -lt "$ROOMN" ]; do RFIRST="$RFIRST${RFIRST:+,}${RIX[k]}:"; k=$((k + 1)); done
  return 0
}
# Keeps the rooms listen_here's answer gives (D121 step 2): several in "$FOLDER/rooms", each with the title this
# folder knows it by (the one the answer names, or the one kept when it was added); one in the room note, as one
# room is kept since step 1; none, neither. `$1` and `$2` are the id and title of the room the answer is for.
rooms_keep() {
  local n=0 j k t line='' out=''
  rooms_of_answer || AN=0
  rooms_list
  # The room kept before (`$3`, `$4`, when the caller has just written the new one), whose title is known only here.
  local nid="$3" nt="$4"
  if [ $# -lt 3 ]; then room_line; nid="$RID"; nt="$RT"; fi
  while [ $n -lt "$AN" ]; do
    t=''
    if [ "${AIDS[n]}" = "$1" ]; then t="$2"
    elif [ "${AIDS[n]}" = "$nid" ]; then t="$nt"
    else
      k=0
      while [ $k -lt "$ROOMN" ]; do [ "${RIDS[k]}" = "${AIDS[n]}" ] && t="${RTS[k]}"; k=$((k + 1)); done
    fi
    line="${AIX[n]}$TAB${AIDS[n]}$TAB$t"
    out="$out$line$NL"
    [ $n -eq 0 ] && j="${AIDS[n]}$TAB$t"
    n=$((n + 1))
  done
  if [ "$AN" -ge 2 ]; then put "$FOLDER/rooms" "${out%"$NL"}"; return 0; fi
  rm -f "$FOLDER/rooms"
  if [ "$AN" -eq 1 ]; then put "$FOLDER/room" "$j"; return 0; fi
  return 1
}

# Who holds this folder, from this computer's own notes (d14): HELD_ROOM 'to "<title>" ' (empty when no room was
# kept), HELD_WHO the AIsle account "Listening is on" named (or one this computer has no name for, for a yes said
# before the room named it) and HELD_NAME the account alone, each with its quotes escaped for a JSON string.
held_by() {
  local a='' eq
  # A quote escaped for JSON: the backslash made by awk, as everywhere here (no backslash in this file).
  eq="$(awk 'BEGIN { printf "%c", 92 }')$q"
  room_line
  HELD_ROOM=''
  [ -n "$RT" ] && HELD_ROOM="to $eq$RT$eq "
  [ -f "$FOLDER/account" ] && { IFS= read -r a < "$FOLDER/account" || :; }
  clean_title "$a"
  if [ -n "$CT" ]; then HELD_WHO="the AIsle account $eq$CT$eq"; HELD_NAME="$eq$CT$eq"
  else HELD_WHO='an AIsle account this computer has no name for yet'; HELD_NAME='that account'; fi
}

# A transcript's path as the hook's JSON gives it, with each backslash doubled, into TP.
transcript_of() {
  local b=''
  TP="$1"
  [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
  IFS= read -r -d '' b < "$DATA/backslash"
  TP="${TP//"$b$b"/"/"}"
}
# Whether chat $1 of this folder is gone (D188): the listener's beat (D56) older than 120 s, and the chat's transcript,
# beside this chat's as reclaim reads it, unchanged for 20 minutes. The beat is the folder's, and only the chat that
# listens writes it, so it counts for that chat ($helper) alone; any other chat is judged by its transcript. The
# transcript's time costs one program (find), only once the beat is old, at a start, a reply or a stop, never per poll. A
# transcript this hook cannot find (no transcript_path, or kept in another project's folder) is taken as unchanged, so
# the beat alone decides. A chat working through a long turn runs no loop, so no beat, and its transcript keeps it live.
# A beat more than 120 s ahead is of a clock that ran ahead and was set right since: it counts as none, or a chat closed
# meanwhile stayed the folder's listener for as long as the clock had been ahead (mission bugs, 2026-12-23).
gone() {
  local b='' tp
  if [ -n "$1" ] && [ "$1" = "$helper" ] && [ -f "$FOLDER/beat" ]; then
    IFS= read -r b < "$FOLDER/beat" || :
    case "$b" in ''|*[!0-9]*) ;; *) stamp; [ $(( NOW - b )) -le 120 ] && [ $(( b - NOW )) -le 120 ] && return 1 ;; esac
  fi
  field transcript_path
  [ -n "$FV" ] || return 0
  transcript_of "$FV"
  tp="${TP%/*}/$1.jsonl"
  [ -f "$tp" ] || return 0
  [ -z "$(find "$tp" -mmin -20 2>/dev/null)" ]
}
# When chat $1 of this folder started, in words a person reads, into CS: the time on the first of its transcript's first
# lines that has one (Claude Code stamps each line, in UTC), or else when it took listening ($FOLDER/since).
chat_start() {
  local tp line n=0 s='' re='"timestamp" *: *"([0-9]{4}-[0-9]{2}-[0-9]{2})T([0-9]{2}:[0-9]{2})'
  CS=''
  field transcript_path
  if [ -n "$FV" ]; then
    transcript_of "$FV"
    tp="${TP%/*}/$1.jsonl"
    if [ -s "$tp" ]; then
      while [ $n -lt 8 ] && IFS= read -r line; do
        n=$((n + 1))
        [[ $line =~ $re ]] && { CS="started ${BASH_REMATCH[1]} ${BASH_REMATCH[2]} UTC"; return 0; }
      done < "$tp"
    fi
  fi
  [ -f "$FOLDER/since" ] && { IFS= read -r s < "$FOLDER/since" || :; }
  if [ -n "$s" ]; then CS="listening since $s UTC"; else CS='its start is not known on this computer'; fi
}
# Whether chat $1's listener is paused at its Claude usage limit (job d17b, the listener's limit_held below), in words for
# whoami's check line, into LW: its note, said-paused-<chat>, holds when the pause ends and how its wall put the reset, so a
# person in another chat here hears the wall too. Bash alone.
limit_words() {
  local u='' w=''
  LW=''
  [ -f "$DATA/said-paused-$1" ] && { IFS=' ' read -r u w < "$DATA/said-paused-$1" || :; }
  case "$u" in ''|*[!0-9]*) return 0 ;; esac
  [ "$u" -gt "${EPOCHSECONDS:-$(date +%s)}" ] || return 0
  LW=", but its Claude account is at its usage limit ($w): paused until then, or until another Claude account is signed in here"
}

# Whether an off (a stop until 0.3.29, D187) must first say what it turns off (d14): it does where this folder listens
# (a chat here said yes and no off came since) and this chat was not told so in the last 10 minutes. It then notes that
# this chat was told and puts the words in STOP_FIRST; the same chat's next off within 10 minutes acts. Elsewhere an off
# acts at once, as before: nothing listens here to lose. A stop is this chat's alone now (quiet_here), and asks nothing.
stop_unsaid() {
  local at=0 said="$FOLDER/stop-said-${sid:-none}"
  { [ -f "$FOLDER/helper" ] && [ ! -f "$FOLDER/stopped" ]; } || return 1
  stamp
  [ -n "$sid" ] && [ -f "$said" ] && { IFS= read -r at < "$said" || :; }
  case "$at" in ''|*[!0-9]*) at=0 ;; esac
  if [ -n "$sid" ] && [ $((NOW - at)) -lt 600 ]; then rm -f "$said"; return 1; fi
  put "$said" "$NOW"
  held_by
  # What a person who meant one room does: in a folder of several rooms, off naming that room turns it alone off (D121
  # step 2); in a folder of one room there is no other room to keep (the 0.3.33 reader's NIT-2: as first written both
  # were told to leave it on). ROOMN is read by the off branch before this runs.
  local one='If this chat is signed in with another AIsle account, leave it on and tell your user.'
  [ "${ROOMN:-0}" -ge 2 ] && one='If they meant one room, call listen_here with off again and that room: only that room is turned off here, and the others keep listening. If this chat is signed in with another AIsle account, leave it on and tell your user.'
  STOP_FIRST="Not done yet, and nothing was turned off: in this folder off turns listening off for the whole folder on this computer, for every room and every AIsle account, not only the room it names. This folder listens ${HELD_ROOM}for $HELD_WHO. If that is what your user asked for, call listen_here with off again within 10 minutes. If they meant only this chat, call listen_here with stop instead: that makes this chat alone quiet, and the folder keeps listening. $one"
  return 0
}

# Off for good in this folder, by "off" (a stop until 0.3.29, D187), until listen_here is said here again: no chat here listens, and its
# worktree is left out of what its clone tells the room, whichever folder said yes for the clone. A chat
# the desktop app started in a worktree has the main folder for its folder (see in_worktree), so the
# worktree it is in stops too: as first written, 0.3.25 kept hearing that chat's edits after its stop
# whenever another folder held the clone's yes, and kept telling the room what the worktree had (the
# review's correctness claim 1). First, as clone_of below sets the clone clone_unyes works on.
stop_here() {
  mkdir -p "$FOLDER" || return 1
  rm -f "$FOLDER/helper" "$FOLDER/answered" "$FOLDER/role" "$FOLDER/room" "$FOLDER/rooms" "$FOLDER/account" "$FOLDER"/stop-said-* "$FOLDER/aisle-acts" "$FOLDER/aisle-acts-asked" "$FOLDER/off-told"
  : > "$FOLDER/stopped"
  chat_folder && mkdir -p "$FO" && : > "$FO/stopped"
  if clone_of "$dir"; then
    folder_of "$TOP"
    mkdir -p "$FO" && : > "$FO/stopped"
    clone_unyes
    stop_unheard
  fi
  yes_index
}
# An "off" reaches the server too: DELETE /watch (D122) takes the folder off its person's connection there, with its name, its
# repository's name, its computer and the lists of unmerged files it told. Up to 0.3.43 nothing called it, so all that stayed
# until the assistant was disconnected or the room left. Nobody waits for it: it goes in the background, and each chat start
# or reply in the folder says it again until the server has said yes. "$FOLDER/off-told" holds how far that is: "told", the
# server has forgotten the folder, or never knew it; "asking <time>", a try is on its way until then; "held <time>", somebody
# is saying "listen here" again, and no late off may take that yes away. With no such note the server is still to be told,
# and so it is of a folder that an older version turned off.
off_state() {
  local w='' t=''
  OFF_STATE=''
  [ -f "$FOLDER/off-told" ] && { IFS=' ' read -r w t < "$FOLDER/off-told" || :; }
  # "told" is about the off it was written after: an older copy that said yes and off again knows no such note.
  [ "$w" = told ] && [ ! "$FOLDER/stopped" -nt "$FOLDER/off-told" ] && { OFF_STATE=told; return 0; }
  case "$t" in ''|*[!0-9]*) return 0 ;; esac
  stamp
  [ "$t" -gt "$NOW" ] && [ $(( t - NOW )) -le 60 ] && OFF_STATE="$w"
  return 0
}
# Is there an off here that the server has not heard of, and that nobody is telling it or taking back?
off_due() {
  { [ -f "$FOLDER/stopped" ] && [ ! -f "$FOLDER/answered" ] && [ -s "$FOLDER/token" ]; } || return 1
  off_state
  [ -z "$OFF_STATE" ]
}
# The folder's turn, which one hook at a time holds while it tells the server of an off, or says "listen here" after one. The
# note alone was not enough: from the look at it to the writing of it is up to a second on a busy computer, and a reply that
# ended in that time found no note and told the server too. The turn is an empty file with the minute in its name: only one
# hook can make it (set -C), and none while the minute before has one. It goes at the end (off_free), and where a hook was
# killed with it, it counts for nothing two minutes later.
off_turn() {
  local m t
  OFF_TURN=''
  stamp
  m=$(( NOW / 60 ))
  t="$FOLDER/off-turn-$m"
  ( set -C; : > "$t" ) 2>/dev/null || return 1
  # Looked at only now: of two that come while one minute ends and the next begins at least one sees the other's file, and
  # who sees it gives way.
  if [ -e "$FOLDER/off-turn-$(( m - 1 ))" ] || [ -e "$FOLDER/off-turn-$(( m + 1 ))" ]; then rm -f "$t"; return 1; fi
  OFF_TURN="$t"
  for t in "$FOLDER"/off-turn-*; do [ "${t##*-}" -lt $(( m - 1 )) ] 2>/dev/null && rm -f "$t"; done
  return 0
}
off_free() { [ -z "$OFF_TURN" ] || rm -f "$OFF_TURN"; OFF_TURN=''; }
off_taken() { set -- "$FOLDER"/off-turn-*; [ -e "$1" ]; }   # whether any hook has the turn
off_tell() {
  local u='' code
  off_due || return 0
  # The folder's credential goes only to the address it listened on (#986).
  [ -f "$FOLDER/url" ] && { IFS= read -r u < "$FOLDER/url" || :; }
  [ "${u:-$UDEF}" = "$U" ] || return 0
  off_turn || return 0
  off_due || { off_free; return 0; }   # since the look above another hook told it, or "listen here" was said
  header_of "$FOLDER"
  stamp
  put "$FOLDER/off-told" "asking $(( NOW + ${AISLE_OFF_SECONDS:-5} + 5 ))" || { off_free; return 0; }
  # The turn is gone: this hook stood still for so long that "listen here" waits no more (off_over). The off is over.
  [ -e "$OFF_TURN" ] || { stamp; put "$FOLDER/off-told" "held $(( NOW + 60 ))"; return 0; }
  code=$(cd / && curl -sS -m "${AISLE_OFF_SECONDS:-5}" -A "aisle-plugin/${VER:-0.0.0}" -o /dev/null -w '%{http_code}' -X DELETE -H @- "$U" 2>/dev/null < "$FOLDER/header")
  case "$code" in
    200|401)
      put "$FOLDER/off-told" told
      # An off said while the clock ran ahead stays newer than this note once the clock is right, and every reply until then
      # told the server again: the off takes the note's time. A later off is newer than both, and is told.
      [ "$FOLDER/stopped" -nt "$FOLDER/off-told" ] && touch -c -r "$FOLDER/off-told" "$FOLDER/stopped" 2>/dev/null
      off_free
      log "off: the server has forgotten this folder ($dir)" ;;
    *) rm -f "$FOLDER/off-told"; off_free; log "off: the server could not be told (HTTP ${code:-none}); it is told at the next chat start or reply in $dir" ;;
  esac
}
# "listen here" again in a folder that is off: a try still on its way goes through first (its curl ends within 5 seconds), and
# then none starts for a minute. By then the yes is said and the notes of the off are gone, or it was refused. It waits by the
# clock, seven seconds and the look that is under way then: seven looks took up to ten and a half on a busy computer, and this
# hook has fifteen for all it does (lt2). An off whose hook was killed goes out no more, nor one whose hook stands still before
# its request. One that stands still at the request itself (curl) for longer than that still goes out, after the new yes too.
off_over() {
  local n=0 none=0 end=$(( SECONDS + 7 ))   # seven looks are the end too: a clock that is set back sets SECONDS back with it
  [ -f "$FOLDER/stopped" ] || return 0
  until off_turn || [ $n -ge 7 ] || [ "$SECONDS" -ge "$end" ]; do
    # Nobody has the turn, and this hook could not make it: two more tries at once, then on without it (a folder that takes no file).
    if ! off_taken; then none=$((none + 1)); [ $none -lt 3 ] || break; continue; fi
    sleep 1
    n=$((n + 1))
  done
  [ -n "$OFF_TURN" ] || rm -f "$FOLDER"/off-turn-*
  off_state
  while [ "$OFF_STATE" = asking ] && [ $n -lt 7 ] && [ "$SECONDS" -lt "$end" ]; do sleep 1; n=$((n + 1)); off_state; done   # an older copy's, which knows no turn
  [ "$OFF_STATE" = told ] || { stamp; put "$FOLDER/off-told" "held $(( NOW + 60 ))"; }
  off_free
}
# D187 (job f38): a chat's stop makes that chat quiet, and only it. Ofir, 2026-11-05 20:45Z: ""stop" should remove only
# the calling chat, not deafen the folder. This mistake happened twice today": a side chat that had taken listening was
# told to stay out, said stop, and the whole folder went deaf, its clone's report of unmerged files with it (19:42:33Z
# and 20:40:16Z, the main laptop's listener log). So the chat is noted quiet ($FOLDER/quiet-<session>), and never takes
# listening again, at its start, by reclaim or at a reply, until its person says listen here in it. When it held
# listening, listening goes back to the chat that held it before (before-<session>, kept at each move), when that chat
# is live (gone) and not quiet itself, and that chat says so at its next turn; or else to the next person's chat here
# that ends a reply, an empty helper meaning no chat holds it. The folder's yes and its clone's reports stay as they
# were: "off" turns the whole folder off (stop_here). QUIET_WHERE says what became of listening.
quiet_here() {
  local h='' p='' when
  mkdir -p "$FOLDER" || return 1
  : > "$FOLDER/quiet-$sid"
  rm -f "$DATA/news-$sid"
  QUIET_WHERE='This folder does not listen to the room on this computer, so nothing else changed.'
  { [ -f "$FOLDER/answered" ] && [ ! -f "$FOLDER/stopped" ]; } || return 0
  [ -f "$FOLDER/helper" ] && { IFS= read -r h < "$FOLDER/helper" || :; }
  QUIET_WHERE='No chat here listens now; the next chat here that ends a reply takes listening over.'
  [ -n "$h" ] || return 0
  QUIET_WHERE='Another chat in this folder still listens, as before.'
  [ "$h" = "$sid" ] || return 0
  helper="$h"
  [ -f "$DATA/before-$sid" ] && { IFS= read -r p < "$DATA/before-$sid" || :; }
  rm -f "$DATA/before-$sid"
  if [ -n "$p" ] && [ "$p" != "$sid" ] && [ ! -f "$FOLDER/quiet-$p" ] && ! gone "$p"; then
    when=$(date -u '+%Y-%m-%d %H:%M')
    echo "$p" > "$FOLDER/helper"
    printf '%s' "$when" > "$FOLDER/since"
    rm -f "$DATA/after-$p"
    printf '%s' "AIsle: this chat listens to the room for this folder again, since $when UTC: the chat that took listening from it said stop. Tell your user in one line." > "$DATA/news-$p"
    chat_start "$p"
    QUIET_WHERE="Listening for this folder went back to the chat that had it before this one ($CS), which says so at its next turn."
  else
    : > "$FOLDER/helper"
    QUIET_WHERE='The chat that listened here before this one is gone (no turn for 20 minutes), quiet itself, or there was none, so the next chat here that ends a reply takes listening over.'
  fi
}
# Is the number in a clone's lock ($1) still a worker of that clone ($2, its notes)? One killed hard (a shutdown, Task Manager)
# leaves its number behind, and after a restart of the computer another program has it soon: a listener, a shell, another
# clone's worker. kill -0 alone took that one for the worker, so the folder had none until it ended, an off said meanwhile
# reached nobody, and what the killed one had heard, names and all, stayed (lt3). Every edit asks this, so it is bash alone, 0.3 ms:
# where there is no /proc (a Mac) the number alone answers, as before. What is no program's number is nobody's: kill -0
# says yes to -1 (everybody) and to 0 (its own group), and a lock written by hand may say so.
worker_lives() {
  case "$1" in ''|0*|*[!0-9]*) return 1 ;; esac
  kill -0 "$1" 2>/dev/null || return 1
  [ ! -r "/proc/$1/cmdline" ] || a_worker "$1" "${2##*/}"
}
# A stop reaches the room through the clone's worker, which names the worktree at its next pass (report).
# With none running (it ended after 12 hours unused, or for a newer copy), a stop said in a folder that does
# not hold the clone's yes reached it only once another folder's hook started one, as a stopped folder's
# hooks start none (covered_here): the server kept that worktree's list until 24 hours after the last report,
# though the privacy page says at once (the promise check's gap 3, d40). Then the token the clone reports with
# gives up all it said, now, in the background, and the next worker sends every list again in full, without
# this worktree. So does the token the room last heard the clone's lists from (sentwith), when the clone's yes
# moved since and no worker has reported with the new one (the 0.3.26 review's promise:1).
stop_unheard() {
  local y='' s='' pid=''
  [ -n "$CLONE" ] || return 0
  [ -f "$CLONE/yes" ] && read -r y < "$CLONE/yes"
  [ -f "$CLONE/sentwith" ] && read -r s < "$CLONE/sentwith"
  [ -n "$y$s" ] || return 0
  [ -f "$CLONE/lock/pid" ] && read -r pid < "$CLONE/lock/pid"
  [ -n "$pid" ] && worker_lives "$pid" "$CLONE" && return 0
  [ -n "$y" ] && give_up "$y" "$CLONE"
  [ -n "$s" ] && [ "$s" != "$y" ] && give_up "$s" "$CLONE"
  rm -f "$CLONE"/w/*.sent "$CLONE/sentwith"
}

# Tell the room that folder token $1 holds nothing of clone $2 any more: a report with no worktree in
# it, which the room takes as the token giving up what it said (the review's V1). In the background,
# so no hook waits on it; nothing to do if the clone never reported.
give_up() {
  local k="$1" d="$2" repo=''
  { [ -n "$k" ] && [ -s "$DATA/folders/$k/header" ] && [ -s "$d/repo" ]; } || return 0
  read -r repo < "$d/repo"
  [ -n "$repo" ] || return 0
  ( cd / && { nohup curl -sS -m 10 -A "aisle-plugin/${VER:-0.0.0}" -o /dev/null -H @- -H 'Content-Type: text/tab-separated-values' --data-binary "aisle-presence${TAB}1${NL}repo${TAB}${repo}${NL}" "${U%/watch}/presence" < "$DATA/folders/$k/header" >/dev/null 2>&1 & } )
}

# Is version $1 older than $2? Dotted numbers, part by part, by bash alone; a missing part is 0.
older() {
  local a="$1" b="$2" x y
  while [ -n "$a$b" ]; do
    x="${a%%.*}"; y="${b%%.*}"
    [[ $x =~ ^[0-9]+$ ]] || x=0
    [[ $y =~ ^[0-9]+$ ]] || y=0
    [ "$x" -lt "$y" ] && return 0
    [ "$x" -gt "$y" ] && return 1
    case "$a" in *.*) a="${a#*.}" ;; *) a='' ;; esac
    case "$b" in *.*) b="${b#*.}" ;; *) b='' ;; esac
  done
  return 1
}

# Is this copy set aside (.orphaned_at) with no newer copy installed in its place: a release rolled back
# (D84)? Claude Code sets the copy before aside at every ordinary update too: on Ofir's PC every copy from
# 0.3.6 to 0.3.24 has one, written the second the next copy was made. As first written, 0.3.26 took any
# set-aside copy for a rollback and ended its worker, so at each update the lock was free for a moment, an
# old chat's next hook started an old worker again, and it ran until a newer chat's hook took it over; and
# when the newest copy failed its check, the chats that fell back to their own copy had no worker at all
# (the 0.3.26 review's xver:1 and xver:2). After an update the newer copy's worker takes the lock over
# (take_over), so the lock is never free. Bash alone, and a folder listing only for a copy set aside.
rolled_back() {
  local re='^([0-9]+)[.]([0-9]+)[.]([0-9]+)$' r="${ROOT%/}" name parent b='' v n me
  [ -e "$r/.orphaned_at" ] || return 1
  name="${r##*[!0-9.]}"
  [[ $name =~ $re ]] || return 0
  me=$((10#${BASH_REMATCH[1]} * 1000000 + 10#${BASH_REMATCH[2]} * 1000 + 10#${BASH_REMATCH[3]}))
  parent="${r%"$name"}"
  # Spelled with backslashes, as handover() may find it.
  case "$parent" in
    */) ;;
    *)
      [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
      IFS= read -r -d '' b < "$DATA/backslash"
      parent="${parent//"$b"//}"
      ;;
  esac
  for v in "$parent"*; do
    [[ ${v##*/} =~ $re ]] || continue
    n=$((10#${BASH_REMATCH[1]} * 1000000 + 10#${BASH_REMATCH[2]} * 1000 + 10#${BASH_REMATCH[3]}))
    [ "$n" -gt "$me" ] && [ ! -e "$v/.orphaned_at" ] && return 1
  done
  return 0
}

# The clone's worker: started if it is not running, and told the clone is still in use. Any hook in a
# folder of the clone does this; the worker ends by itself 12 hours after the last one.
worker_up() {
  local pid='' v='' was='' taker=''
  [ -n "$CLONE" ] || return 0
  recently_gone && return 0
  resting && return 0
  # A copy rolled back (D84) starts no worker: one would end at its first look (plugin_gone). A copy set
  # aside by an update does: a chat falls back to it only when the newer copy fails its check (ready).
  rolled_back && return 0
  # Never before its person was told what it shares (above NEWS_LINE).
  [ -f "$CLONE/told" ] || return 0
  [ -d "$CLONE" ] || mkdir -p "$CLONE" || return 0
  if [ ! -s "$CLONE/common" ]; then
    [ -n "$COMMON" ] || return 0
    put "$CLONE/common" "$COMMON"
  fi
  [ -s "$CLONE/salt" ] || put "$CLONE/salt" "$(head -c 16 /dev/urandom | b64url)"
  : 2>/dev/null > "$CLONE/beat"
  [ -f "$CLONE/lock/pid" ] && read -r pid < "$CLONE/lock/pid"
  if [ -n "$pid" ] && worker_lives "$pid" "$CLONE"; then
    # A worker from an older copy of the plugin ends at its next look, and this copy's worker, started
    # now, takes its lock over at once (worker_main), unless one does already. Never a newer one: chats
    # opened before an update run the old copy, and the two stopped each other's worker in turn (the
    # review's P7).
    # A ver there but empty is one being written by a copy before 0.3.40, which truncated it first: its
    # worker is not older, so it is left alone. As first written an empty one read as older, and a hook
    # that read in that moment stopped a newer worker just started (CI run 51131607428, lv1). No ver at
    # all is a copy from before the lock had one, and is older.
    if [ -f "$CLONE/lock/ver" ]; then
      read -r v < "$CLONE/lock/ver"
      [ -n "$v" ] || return 0
    fi
    older "$v" "${VER:-0.0.0}" || return 0
    # "stop" is said by the worker started below, once its own pid is in the lock (take_over), and not here:
    # an old worker that looked between the two found its own pid there still and took the whole lock along
    # as it ended, and the new one, left with none, ended too, without a word (lt2). Where one is taking
    # over already ("take", its mark, says from whom and who), none is started beside it. One killed on the way
    # leaves that mark behind, and the one started here goes on in its place. A mark that does not say so was made
    # by 0.3.49, or this very moment: so "stop" is said here then, the old one ends, its lock goes, and the next
    # hook starts one. By way of the mark (lock_put), since the lock may have changed hands after this look:
    # written straight into it, "stop" ended the worker that had made a new one (lt3).
    if [ -d "$CLONE/lock/take" ]; then
      [ -f "$CLONE/lock/take/old" ] && read -r was taker < "$CLONE/lock/take/old"
      if [ "$was" = "$pid" ] && [ -n "$taker" ]; then worker_lives "$taker" "$CLONE" && return 0
      else
        [ -e "$CLONE/lock/stop" ] || c="$CLONE" lock_put stop '' 2>/dev/null
        [ -d "$CLONE/lock/take" ] && return 0
      fi
    fi
  fi
  # Detached twice, so no pipe of this hook stays open (Claude Code would wait on it), and this hook
  # ending, or being stopped, does not end the worker.
  ( nohup bash "$SELF" --worker "$CLONE" </dev/null >/dev/null 2>&1 & )
}

# Where the notes on one worktree are: its name to the room (a hash with this clone's own salt, so the
# name says nothing of where it is), its folder's notes and its git dir, into WID, WFOLDER and WGD.
# Worked out the first time a path is seen and kept in the clone's notes. The worker reads those notes
# once and keeps them by the letters of each path (see yes_key), as bash variables: a line is never changed
# once written, and read again for every worktree at every pass they cost 2.1 s of a pass on Ofir's PC.
known() {
  local id sp v l hits seen=''
  WID='' WFOLDER='' WGD=''
  if [ -z "$KNOWN_READ" ]; then
    KNOWN_READ=1
    slurp "$c/known"
    lines_of hits
    for l in "${hits[@]}"; do
      # The version before gave two worktrees that share a spelling one name: the line of the second is passed over, so that
      # it is named anew below.
      id="${l#*"$TAB"}"
      id="${id%%"$TAB"*}"
      case "$NL$seen" in
        *"$NL$id$TAB"*) v="$NL$seen"; v="${v#*"$NL$id$TAB"}"; same_place "${v%%"$NL"*}" "${l%%"$TAB"*}" || continue ;;
        *) seen="$seen$id$TAB${l%%"$TAB"*}$NL" ;;
      esac
      known_keep "$l"
    done
  fi
  yes_key "$1"
  v="AISLE_KNOWN_$key"
  SL="${!v}"
  if [ -n "$SL" ]; then
    lines_of hits
    for l in "${hits[@]}"; do
      [ "${l%%"$TAB"*}" = "$1" ] || continue
      l="${l#*"$TAB"}"; WID="${l%%"$TAB"*}"
      l="${l#*"$TAB"}"; WFOLDER="${l%%"$TAB"*}"
      WGD="${l#*"$TAB"}"
      return 0
    done
  fi
  case "$1" in *"$TAB"*|*"$NL"*) return 1 ;; esac
  WGD=$(git -c safe.bareRepository=explicit -C "$1" rev-parse --absolute-git-dir 2>/dev/null) || return 1
  sp=$(spell "$1")
  WID=$(printf 'aisle-worktree:%s:%s' "$salt" "$sp" | sha | cut -c1-16)
  # And two worktrees of the clone that share a spelling were one to the room, each report of one taking the other's list
  # away: the second has its name from its whole path (above place_of).
  slurp "$c/known"
  lines_of hits
  for l in "${hits[@]}"; do
    [[ $l == *"$TAB$WID$TAB"* ]] || continue
    same_place "${l%%"$TAB"*}" "$1" || WID=$(printf 'aisle-worktree:%s:%s' "$salt" "$(whole_name "$1")" | sha | cut -c1-16)
    break
  done
  folder_of "$1" "$sp"
  WFOLDER="$FO"
  l="$1$TAB$WID$TAB$WFOLDER$TAB$WGD"
  printf '%s%s' "$l" "$NL" >> "$c/known"
  known_keep "$l"
}
known_keep() {
  local v
  yes_key "${1%%"$TAB"*}"
  v="AISLE_KNOWN_$key"
  printf -v "$v" '%s%s%s' "${!v}" "$1" "$NL"
}

# The committed part of a worktree's unmerged paths against the base: one line each, newest first, of
# how many commits changed it, the newest 8 of them, and the path, tab-separated. A path counts when
# base..HEAD changed it and it still differs both from where the branch left the base and from the base
# itself, so a change that was reverted, or merged already as a squash, is not said.
committed() {
  local w="$1" head="$2" mb="$3" t="$TMP"
  git -C "$w" -c core.quotePath=off diff --no-color --no-ext-diff --name-only --no-renames "$mb" "$head" > "$t/1" 2>/dev/null || return 1
  git -C "$w" -c core.quotePath=off diff --no-color --no-ext-diff --name-only --no-renames "$base" "$head" > "$t/2" 2>/dev/null || return 1
  git -C "$w" -c core.quotePath=off log --no-color --no-show-signature --no-renames --abbrev=12 --format=%x09%h --name-only "$base..$head" > "$t/3" 2>/dev/null || return 1
  # Any awk: no arrays sorted, no lengths of arrays, every comparison a string one.
  LC_ALL=C awk '
    BEGIN { T = sprintf("%c", 9); k = 0 }
    part == 1 { if ($0 != "") a[$0] = 1; next }
    part == 2 { if ($0 != "") b[$0] = 1; next }
    substr($0, 1, 1) == T { id = substr($0, 2); next }
    $0 == "" || !($0 in a) || !($0 in b) || (($0, id) in had) { next }
    {
      had[$0, id] = 1
      if (!($0 in n)) { order[++k] = $0; n[$0] = 0 }
      if (++n[$0] <= 8) ids[$0] = ids[$0] "," id
    }
    END { for (i = 1; i <= k; i++) print n[order[i]] T substr(ids[order[i]], 2) T order[i] }
  ' part=1 "$t/1" part=2 "$t/2" part=3 "$t/3"
}

# A worktree's list as the room hears it, from its committed part and its git status, one line each:
# f, its commits ("wip" first for a change not committed yet), the path, tab-separated. Paths git has
# to quote (a tab, a quote or a newline in the name) and Unity's .meta files are left out, and so is
# everything past the first 512. Into the file $3, the same list with only what its commits changed, for
# a worktree that has not moved for STALE_DAYS days (chosen); into $4, the files of the list it has not
# committed that are there to be looked at (active): a deleted one has no time to read.
listed() {
  AISLE_Q="$3" AISLE_F="$4" LC_ALL=C awk '
    BEGIN { T = sprintf("%c", 9); Q = sprintf("%c", 34); FS = T; k = 0; out = 0; qf = ENVIRON["AISLE_Q"]; ff = ENVIRON["AISLE_F"]; printf "" > qf; printf "" > ff }
    part == 1 { order[++k] = $3; n[$3] = $1; ids[$3] = $2; next }
    {
      # git status --porcelain=v2: "1 XY sub mH mI mW hH hI path", "u XY sub m1 m2 m3 mW h1 h2 h3 path".
      t = substr($0, 1, 2)
      if (t == "1 ") skip = 8
      else if (t == "u ") skip = 10
      else next
      p = $0
      for (i = 0; i < skip; i++) p = substr(p, index(p, " ") + 1)
      if (p == "" || (p in wip)) next
      wip[p] = 1
      if (index(substr($0, 3, 2), "D") > 0) gone[p] = 1
      if (!(p in n)) { order[++k] = p; n[p] = 0; ids[p] = "" }
    }
    END {
      for (i = 1; i <= k && out < 512; i++) {
        p = order[i]
        if (substr(p, 1, 1) == Q || p ~ /[.]meta$/) continue
        fit = (p in wip) ? 7 : 8
        s = (p in wip) ? "wip" : ""
        m = split(ids[p], x, ",")
        for (j = 1; j <= m && j <= fit; j++) s = s (s == "" ? "" : ",") x[j]
        if (n[p] > fit) s = s ",+"
        print "f" T s T p
        out++
        if (p in wip) { if (!(p in gone)) print p > ff; s = substr(s, 5) }
        if (s != "") print "f" T s T p > qf
      }
    }' part=1 "$1" part=2 "$2"
}

# The hashes of a worktree's list and of its list of commits alone, 16 hex digits each, into hash and
# qhash ("-" for the second when its commits changed nothing), by one program. A line of sha256sum's
# starts with a backslash when the file's name has one. "$L.h" keeps the list's hash alone, as 0.3.24
# wrote it: a 0.3.24 worker on the same computer (an old chat's, open for days, D84) reads that whole
# line as the hash it sends, and the room read none of a report where it was two (the combo review's
# upgrade:0). qhash goes in "$L.qh", a note 0.3.24 never reads, after the list's hash it was made
# with, so a list 0.3.24 rewrote since is known by its hash (one_worktree). With $1 set, "$L.q" was not
# made from this list in this pass, and "$L.qh" is not written, so the next pass makes it again.
hashes() {
  local out
  out=$(sha_files "$L" "$L.q" 2>/dev/null)
  hash="${out%%"$NL"*}"; hash="${hash#[!0-9a-f]}"; hash="${hash:0:16}"
  qhash="${out#*"$NL"}"; qhash="${qhash#[!0-9a-f]}"; qhash="${qhash:0:16}"
  [[ $hash =~ ^[0-9a-f]{16}$ ]] || hash=$(sha < "$L" | cut -c1-16)
  [ -s "$L.q" ] && [[ $qhash =~ ^[0-9a-f]{16}$ ]] || qhash=-
  keep "$L.h" "$hash"
  [ -n "$1" ] || keep "$L.qh" "$hash $qhash"
  OWN=1
}

# A git status without its "# branch." lines, into BODY: a fetch changes "# branch.ab", which is not the
# worktree moving.
body() {
  BODY="$1"
  while [ "${BODY:0:2}" = "# " ]; do
    case "$BODY" in *"$NL"*) BODY="${BODY#*"$NL"}" ;; *) BODY='' ;; esac
  done
}

# What changed between two lists, into the record: a line for each that came (+) or went (-), from
# its field $5 on. $1 the list before (it may not exist), $2 the list now, $3 the writer, $4 what it
# is, $6 a field said before the rest.
changes() {
  local before=/dev/null
  [ -f "$1" ] && before="$1"
  stamp
  logto "$3" "$4" || return 0
  LC_ALL=C awk -v pre="$NOW$TAB$4${6:+$TAB$6}" -v from="$5" '
    BEGIN { T = sprintf("%c", 9) }
    function rest(l,   i) { for (i = 1; i < from; i++) l = substr(l, index(l, T) + 1); return l }
    part == 1 { old[$0] = 1; next }
    { if ($0 in old) delete old[$0]; else print pre T "+" T rest($0) }
    END { for (l in old) print pre T "-" T rest(l) }
  ' part=1 "$before" part=2 "$2" >> "$LOGF"
}

# When a worktree last moved (0.3.25), in seconds, into ACT. Kept in "$L.a" as "<when> <looked> <head>",
# the note's own time being when it was last looked at. It moved, at this pass, when its head is not the
# one kept (a commit, a checkout, a reset), when its git status moved (MOVED), or when a file it has not
# committed is newer than the note. Never by its reflog file's time: a git gc, a git maintenance run or a
# reflog expire rewrites every worktree's logs/HEAD, and 3 days of every worktree came back as moved (the
# review's F5). The reflog is read once, at a worktree's first look, and then for the time its last entry
# itself says. The files are looked at again once in each ACTIVE_LOOK seconds: in Git Bash one test of a
# file's time costs about 0.3 ms, and 1 ms for one that is not there (measured 2026-10-20), and Ofir's
# clone has 7,342 files not committed across 58 worktrees. Each worktree looks at its own moment of those
# 10 minutes, set by its id, so the looks spread over the passes rather than all falling in the same one
# (7 s of a pass on Ofir's PC). Bash's own tests, but a worktree's first look, which reads its newest
# file's time with one program.
ACTIVE_LOOK=600
active() {
  local w="$1" a="$L.a" at='' looked='' was='' p new='' f='' off=0 list r ep='' t
  [ -f "$a" ] && read -r at looked was < "$a"
  { [[ $at =~ ^[0-9]+$ ]] && [[ $looked =~ ^[0-9]+$ ]]; } || at=''
  if [ -n "$at" ]; then
    ACT=$at
    # A note from before the head was kept in it has none to compare: the files and MOVED say. EDITED
    # holds the worktrees Claude was about to edit a file in since the last pass (presence_note).
    if [ -n "$MOVED" ] || { [ -n "$was" ] && [ "$was" != "$head" ]; }; then new=1
    elif [[ $EDITED == *"$NL$WID$NL"* ]]; then new=1
    else
      [[ ${WID:0:3} =~ ^[0-9a-f]+$ ]] && off=$(( 16#${WID:0:3} % ACTIVE_LOOK ))
      [ "$PASS_AT" -ge "$looked" ] && [ $(( (PASS_AT + off) / ACTIVE_LOOK )) -eq $(( (looked + off) / ACTIVE_LOOK )) ] && [ "$was" = "$head" ] && return 0
      slurp "$L.f"
      lines_of list
      for p in "${list[@]}"; do [ "$w/$p" -nt "$a" ] && { new=1; break; }; done
    fi
    [ -n "$new" ] && ACT=$PASS_AT
  else
    # The reflog's last line, "<old> <new> <name> <email> <time> <zone>", a tab and what it did: its time,
    # which a gc keeps as it was. Its last 4 KB are enough for one line. With no reflog (it can be turned
    # off), the time of the HEAD file, which a gc does not write.
    slurp "$WGD/logs/HEAD"
    r="$SL"
    [ "${#r}" -gt 4096 ] && r="${r: -4096}"
    case "$r" in *"$NL"*) r="${r##*"$NL"}" ;; *) [ "${#SL}" -gt 4096 ] && r='' ;; esac
    r="${r%%"$TAB"*}"; r="${r% *}"; ep="${r##* }"
    [[ $ep =~ ^[0-9]+$ ]] || { ep=''; [ -f "$WGD/HEAD" ] && f="$WGD/HEAD"; }
    slurp "$L.f"
    lines_of list
    for p in "${list[@]}"; do
      if [ -n "$f" ]; then [ "$w/$p" -nt "$f" ] && f="$w/$p"; else [ -e "$w/$p" ] && f="$w/$p"; fi
    done
    ACT=$ep
    if [ -n "$f" ]; then
      # GNU's date, and BSD's since 2015, then BSD's stat. A time neither can read is now: a worktree is
      # never left out for want of one.
      t=$(date -r "$f" +%s 2>/dev/null) || t=''
      [[ $t =~ ^[0-9]+$ ]] || t=$(stat -f %m "$f" 2>/dev/null) || t=''
      [[ $t =~ ^[0-9]+$ ]] || t=$PASS_AT
      { [ -z "$ACT" ] || [ "$t" -gt "$ACT" ]; } && ACT=$t
    fi
    [ -n "$ACT" ] || ACT=$PASS_AT
  fi
  keep "$a" "$ACT $PASS_AT $head"
}

# One look at a worktree: its list kept in the clone's notes, and a line for the report to come. What it has in
# each of the pass's lists (COVERED, INDEX, WTS, ACTS, IDS, CURRENT, each written once after the pass, and STOPS, the
# worktrees that said stop, for the report) is kept at its place in git's list, WT_N, in IN_COVERED and so on: the
# pass joins them, and what one that rests has in them stands (look).
REST_AFTER=86400
one_worktree() {
  local w="$1" L line head='' mb key='' st='' seen='' was='' hash='' qhash='' more='' made='' OWN='' sn lk due='' n=$WT_N
  REST[n]='' IN_CURRENT[n]='' IN_STOPS[n]='' IN_COVERED[n]='' IN_INDEX[n]='' IN_WTS[n]='' IN_IDS[n]='' IN_ACTS[n]=''
  MOVED=''
  [ -d "$w" ] || return 0
  known "$w" || return 0
  IN_CURRENT[n]="$w$TAB$WID$TAB$WFOLDER$TAB$WGD$NL"
  # Left out when its own folder said stop, whoever said yes for the clone, and named to the room as one to
  # forget (report).
  [ -f "$WFOLDER/stopped" ] && { IN_STOPS[n]="$WID$NL"; return 0; }
  IN_COVERED[n]="$w$NL"
  yes_key "$w"
  IN_INDEX[n]="$key$TAB$WID$NL"
  { [ -n "$base" ] && [ -z "$shallow" ]; } || return 0
  L="$c/w/$WID"
  # This copy's notes on the list ("$L.q", "$L.f", "$L.qh") stand only for the list they were made from.
  # A 0.3.24 pass rewrites the list and "$L.h", never them, so they are made again from the list when
  # "$L.qh" was made with another list than "$L.h" names, or there is none, or "$L.h" holds two hashes
  # (as 0.3.25 first wrote it): never trusted as they are (the combo review's merge:1).
  # No test first: in Git Bash a test of a file costs about as much as reading it, and a note that is not
  # there leaves the names empty, which is not this copy's own (the worker's errors go nowhere).
  read -r hash more < "$L.h"
  read -r made qhash < "$L.qh"
  [ -n "$hash" ] && [ -z "$more" ] && [ "$made" = "$hash" ] && [ -n "$qhash" ] && OWN=1
  if [ -f "$WGD/MERGE_HEAD" ] || [ -f "$WGD/CHERRY_PICK_HEAD" ] || [ -f "$WGD/REVERT_HEAD" ] || [ -d "$WGD/rebase-merge" ] || [ -d "$WGD/rebase-apply" ]; then
    # Halfway through a merge or a rebase the index holds the other side's changes too, so the room
    # keeps what this worktree had before it began.
    [ -f "$L" ] || return 0
    [ -f "$L.k" ] && read -r head mb < "$L.k"
  else
    # This copy's own last look ("$L.sn"), which 0.3.24 never writes: a move only a 0.3.24 pass saw is
    # still a move here, and "$L.f" is made again. "$L.seen" when there is none yet (just upgraded). Read
    # once in a worker's life and then kept in memory with it, as "=" and the look, so a quiet pass reads
    # no note at all: on a bash older than 5.2 each read of one forks (slurp).
    sn="AISLE_SN_$WID"
    seen="${!sn}"
    lk="AISLE_LK_$WID"
    # The git status of a worktree whose HEAD, index and reflog have not changed since its last look
    # ("$L.l", written just before it), and that no edit hook named, is the last one, kept in memory:
    # git looks again only when one of them changes, or once every LOOK_EVERY seconds for a file changed
    # outside Claude and not staged. Measured on 0.3.28 (research/d21-cpu/MEASURE.md): a git status for
    # each of 40 worktrees was 1.36 s of a 1.61 s pass and 41 of its 46 programs, every 40 s all day.
    # Only a clean worktree is skipped (its last look named no file): one with files not committed is
    # looked at every pass, so a file deleted or made again there and never staged is told at once
    # (plugin-xver's 0.3.24 test).
    if [ -n "$seen" ] && [[ "$NL${seen#=}" != *"$NL"[12u]" "* ]] && [ -n "${!lk}" ] && [ "$PASS_AT" -lt "${!lk}" ] && [[ $EDITED != *"$NL$WID$NL"* ]] && [ ! "$WGD/HEAD" -nt "$L.l" ] && [ ! "$WGD/index" -nt "$L.l" ] && [ ! "$WGD/logs/HEAD" -nt "$L.l" ]; then
      st="${seen#=}"; st="${st#*"$NL"}"
    else
      : 2>/dev/null > "$L.l"
      # The first look of each is spread over the period by its id, so they do not all fall in one pass.
      if [ -z "${!lk}" ] && [[ ${WID:0:3} =~ ^[0-9a-f]+$ ]]; then due=$(( PASS_AT + 1 + 16#${WID:0:3} % LOOK_EVERY )); else due=$(( PASS_AT + LOOK_EVERY )); fi
      # Straight from git: bash reads what a program prints in blocks, on every bash, and this starts no
      # process more than the git. Written out for listed() only when the list is made again. It looks at the files
      # itself (core.fsmonitor=false), so it starts no watcher program that a folder's config names.
      st=$(git --no-optional-locks -C "$w" -c core.quotePath=off -c core.fsmonitor=false status --porcelain=v2 --branch --no-renames -uno --ignore-submodules 2>/dev/null) || return 0
    fi
    line="${st%%"$NL"*}"
    head="${line#"# branch.oid "}"
    { [ "$head" != "$line" ] && [ "$head" != "(initial)" ]; } || return 0
    if [ -n "$seen" ]; then seen="${seen#=}"
    else
      slurp "$L.sn"
      [ -n "$SL" ] || slurp "$L.seen"
      seen="$SL"
      printf -v "$sn" '=%s' "$seen"
    fi
    # The worktree itself moved, not just the base or its upstream: a file changed, was deleted, was
    # staged. Then when it last moved is this pass (active); a commit or a checkout moves its head.
    was="${seen#*"$NL"}"
    if [ "$st" != "$was" ]; then body "$was"; was="$BODY"; body "$st"; [ "$BODY" = "$was" ] || MOVED=1; fi
    # Nothing moved since the last look, neither this worktree nor the base: its list stands.
    if [ -z "$OWN" ] || [ "$base$NL$st" != "$seen" ] || [ ! -f "$L" ] || [ ! -f "$L.q" ]; then
      [ -f "$L.k" ] && IFS= read -r key < "$L.k"
      if [ "$key" != "$head $base" ] || [ ! -f "$L.c" ]; then
        # An orphan branch has nothing to be merged into the base, and so nothing to say.
        mb=$(git -C "$w" merge-base "$base" "$head" 2>/dev/null) || return 0
        committed "$w" "$head" "$mb" > "$TMP/c" || return 0
        mv -f "$TMP/c" "$L.c"
        keep "$L.k" "$head $base"
      fi
      printf '%s%s' "$st" "$NL" > "$TMP/st"
      listed "$L.c" "$TMP/st" "$TMP/q" "$TMP/f" > "$TMP/list" || return 0
      mv -f "$TMP/f" "$L.f"
      if same_file "$TMP/list" "$L" && [ -f "$L.q" ]; then
        rm -f "$TMP/list"
        # The list stands; this copy's notes on it are made again when they were not its own.
        if [ -n "$OWN" ]; then rm -f "$TMP/q"; else mv -f "$TMP/q" "$L.q"; hashes; fi
      else
        # Every change to what this worktree has unmerged goes into the record, with its commits.
        changes "$L" "$TMP/list" "clone-$CID" own 2 "$WID"
        mv -f "$TMP/list" "$L"
        mv -f "$TMP/q" "$L.q"
        hashes
        DIRTY=1
      fi
      # "$L.seen" exactly as 0.3.24 writes it (git's last newline kept), so a 0.3.24 pass reads it as
      # its own and does not list every worktree again.
      keep "$L.seen" "$base$NL$st$NL"
      keep "$L.sn" "$base$NL$st"
      printf -v "$sn" '=%s' "$base$NL$st"
    fi
    # Only a look whose notes stand is kept for the passes after it.
    if [ "${!sn}" = "=$base$NL$st" ]; then [ -z "$due" ] || printf -v "$lk" '%s' "$due"; else printf -v "$lk" '%s' ''; fi
  fi
  # Halfway through a merge the notes are kept as they are, and their hashes worked out for this pass.
  [ -n "$OWN" ] || hashes merging
  IN_WTS[n]="$WID$TAB$hash$TAB$head$TAB$WGD$NL"
  IN_IDS[n]="$WID "
  active "$w"
  IN_ACTS[n]="$ACT$TAB$WID$TAB$qhash$NL"
  # It rests from here (look): not halfway through a merge (no lk then), clean, and its next git status due within one
  # period (it can be far off once the clock went back).
  if [ -n "$lk" ] && [ $(( PASS_AT - ACT )) -gt "$REST_AFTER" ] && [[ "$NL$st" != *"$NL"[12u]" "* ]] && [ -n "${!lk}" ] && [ "${!lk}" -le $(( PASS_AT + LOOK_EVERY )) ]; then
    REST[n]="$w" REST_ID[n]="$WID" REST_DUE[n]="${!lk}"
  fi
}
# The pass's look at the worktree $1, unless it rests (d21, research/d21-cpu/REST-NOTES.md). Every pass looked at every
# one, 13 tests of files and 3 reads each, 0.1 to 1 ms a piece in Git Bash: with 185 worktrees, most not moved for weeks,
# the worker held 2% of a core on Ofir's PC (2026-12-23), most of it for this. Now one that has not moved for REST_AFTER
# seconds, and whose last git status named no file, is not looked at until its next git status is due (once every
# LOOK_EVERY seconds, at its own moment). It is looked at in the next pass once an edit hook named it (EDITED), and with
# all the others when pass() says so; one new at its place in git's list has another path. One that said stop never
# rests, so a yes said there again is heard at once. What is heard later than before, up to LOOK_EVERY seconds after it:
# a commit, a staging or a checkout with no edit hook before it, so made outside Claude or by a command Claude ran. A
# function of its own, as bash copies a function whole at each call: 0.2 ms for one_worktree.
look() {
  if [ "${REST[WT_N]}" != "$1" ] || [ "$PASS_AT" -ge "${REST_DUE[WT_N]}" ] || [[ $EDITED == *"$NL${REST_ID[WT_N]}$NL"* ]]; then one_worktree "$1"; fi
  WT_N=$(( WT_N + 1 ))
}

# Which worktrees the room hears of (0.3.25), into "$TMP/send", one wts line each: the 32 it keeps of a
# clone (PRESENCE.WORKTREES), those that moved last first. One that has not moved for STALE_DAYS days is
# heard of by its commits alone: the files it has not committed are left out, so nobody is warned of work
# abandoned there, but a branch waiting to be merged still is (its line carries the hash of "$L.q" and
# ends in a tab and q). One with no commit to merge is left out, and counted; so are those past the 32.
# The counts go into "$c/counts" (all, sent, left out, past the 32, sent by their commits alone) for
# whoami's check, and into the record when they change. 0.3.24 sent the first 32 of git's list, the
# oldest: on Ofir's PC (2026-10-20) the 25 newest of 57 went unheard, the ones in use now among them,
# while old agent worktrees with 340 to 396 files not committed each filled the warnings (R27,
# live-git.md, Faults B and C). As first written, 0.3.25 left out a quiet branch's commits too (the
# review's correctness claim 2).
STALE_DAYS=3
chosen() {
  local all='' sent='' stale='' over='' quiet='' was=''
  # The counts' file by its name in the environment: a path given with -v loses its backslashes.
  AISLE_N="$TMP/n" LC_ALL=C awk -v now="$PASS_AT" -v old=$(( STALE_DAYS * 86400 )) -v cap=32 '
    BEGIN { T = sprintf("%c", 9); FS = T; k = 0; n = 0; st = 0; qs = 0 }
    part == 1 { at[$2] = $1 + 0; qh[$2] = $3; next }
    {
      n++
      a = ($1 in at) ? at[$1] : now + 0
      line = $0
      if (now - a >= old) {
        if (!(($1 in qh) && qh[$1] ~ /^[0-9a-f]+$/)) { st++; next }
        line = $1 T qh[$1] T $3 T $4 T "q"
      }
      # Newest first, by insertion: a clone has a few dozen worktrees. Equal times keep git order.
      for (i = ++k; i > 1 && t[i - 1] < a; i--) { t[i] = t[i - 1]; l[i] = l[i - 1] }
      t[i] = a; l[i] = line
    }
    END {
      for (i = 1; i <= k && i <= cap; i++) { print l[i]; if (substr(l[i], length(l[i]) - 1) == T "q") qs++ }
      printf "%d%s%d%s%d%s%d%s%d", n, T, (k < cap ? k : cap), T, st, T, (k > cap ? k - cap : 0), T, qs > ENVIRON["AISLE_N"]
    }' part=1 "$TMP/act" part=2 "$TMP/wts" > "$TMP/send" || cp "$TMP/wts" "$TMP/send"
  [ -f "$TMP/n" ] && IFS="$TAB" read -r all sent stale over quiet < "$TMP/n"
  [ -f "$c/counts" ] && IFS= read -r was < "$c/counts"
  [ "$all$TAB$sent$TAB$stale$TAB$over$TAB$quiet" = "$was" ] && return 0
  put "$c/counts" "$all$TAB$sent$TAB$stale$TAB$over$TAB$quiet"
  record "clone-$CID" sent "$all" "$sent" "$stale" "$over" "$quiet"
}

# How many bytes the lists of one report may take together. The room takes 512 KB in all (server/app.mjs), and refuses a
# larger report whole: after each start of the server it asks for every list in full, 32 of up to 512 paths, and a clone
# with that much sent more, was refused, and tried the same again an hour later, so nobody heard of that computer's
# unmerged work (job ps1; the server's black box showed it on 2026-12-24).
REPORT_MOST=400000
# The bytes of SL, into BYTES: a letter may be more than one.
bytes_of() { local LC_ALL=C; BYTES=${#SL}; }
# SL cut to REPORT_MOST bytes, after a whole line: one list alone can be longer (512 paths of 800 bytes), and was refused with
# every other list of its computer, once an hour (job lt1). The room hears of the paths that fit.
cut_list() { local LC_ALL=C; SL="${SL:0:$REPORT_MOST}"; SL="${SL%"$NL"*}"; BYTES=${#SL}; }

# One report to the room, for every worktree: in full when the room may not have its list, else its
# hash alone. Sets NEED to the worktrees the room asks for in full, and LATER to how many lists this report
# left for the next one (REPORT_MOST): until that comes the room tells nobody of those, and keeps only since when
# each path is on its list. The room's answer is kept as it came, but for when each was last reported, which changes
# at every pass.
report() {
  local wt hash head gd sent code etag='' line rest who other since ids role='' mode='' ver='' at='' n=0 answer send q stops full=0 later=0
  NEED=''
  LATER=0
  # A report the room refused as it was (too big, say) is not sent again for an hour: sent in full
  # every pass, it was refused every pass (the review's P6).
  if [ -f "$c/refused-at" ]; then
    read -r at < "$c/refused-at"
    case "$at" in ''|*[!0-9]*) at=0 ;; esac
    stamp
    [ $((NOW - at)) -lt 3600 ] && return 0
    rm -f "$c/refused-at"
  fi
  { printf 'aisle-presence%s1%s' "$TAB" "$NL"; printf 'repo%s%s%s' "$TAB" "$repo" "$NL"; } > "$TMP/report"
  # The yes folder's own name and its repository's name (D151, job f33), never a path or an address: shown to its
  # person alone, on their own page. The folder-name line goes even when empty, so the room knows this plugin sends
  # names and a repository that lost its origin loses its name there too. A room from before f33 skips both lines.
  printf 'folder-name%s%s%s' "$TAB" "$NAME_F" "$NL" >> "$TMP/report"
  [ -n "$NAME_R" ] && printf 'repo-name%s%s%s' "$TAB" "$NAME_R" "$NL" >> "$TMP/report"
  # Every worktree of the clone whose own folder said stop, by its id alone, at every report: the room
  # forgets all it kept of it at once. Since d22 it keeps a worktree left out of a report until its list
  # would have run out (8 hours for what is not committed, 24 for commits), so leaving it out is not
  # enough for "saying stop makes the server forget that folder's lists at once". A room before d22 skips
  # the line. Never a w line for it.
  SL="$STOPS"
  lines_of stops
  for line in "${stops[@]}"; do printf 'x%s%s%s' "$TAB" "$line" "$NL"; done >> "$TMP/report"
  : > "$TMP/full"
  # The worktrees chosen for the room, 32 at most (chosen).
  slurp "$TMP/send"
  lines_of send
  for line in "${send[@]}"; do
    wt="${line%%"$TAB"*}"
    line="${line#*"$TAB"}"
    hash="${line%%"$TAB"*}"
    # One that has not moved for STALE_DAYS days: what its commits changed, alone (chosen).
    q=''
    case "$line" in *"${TAB}q") q=.q ;; esac
    n=$((n + 1))
    sent=''
    [ -f "$c/w/$wt.sent" ] && read -r sent < "$c/w/$wt.sent"
    if [ "$sent" = "$hash" ]; then
      printf 'w%s%s%s%s%ssame%s' "$TAB" "$wt" "$TAB" "$hash" "$TAB" "$NL" >> "$TMP/report"
    else
      slurp "$c/w/$wt$q"
      bytes_of
      [ "$BYTES" -gt "$REPORT_MOST" ] && cut_list
      if [ "$full" -gt 0 ] && [ $((full + BYTES)) -gt "$REPORT_MOST" ]; then n=$((n - 1)); later=$((later + 1)); continue; fi
      full=$((full + BYTES + 1))
      printf 'w%s%s%s%s%sfull%s' "$TAB" "$wt" "$TAB" "$hash" "$TAB" "$NL" >> "$TMP/report"
      [ -n "$SL" ] && printf '%s%s' "$SL" "$NL" >> "$TMP/report"
      printf '%s%s%s%s' "$wt" "$TAB" "$hash" "$NL" >> "$TMP/full"
    fi
  done
  [ -f "$c/etag" ] && read -r etag < "$c/etag"
  above_data
  local ours="$DATA_NAME/clones/${c##*/}/tmp"
  code=$(cd "$ABOVE_DATA" && curl -sS -m 20 -A "aisle-plugin/${VER:-0.0.0}" -o "./$ours/answer" -w '%{http_code}' -H @- -H 'Content-Type: text/tab-separated-values' -H "If-None-Match: ${etag:--}" --data-binary "@$ours/report" "${U%/watch}/presence" 2>/dev/null < "$DATA/folders/$yes/header")
  case "$code" in
    200|304)
      # The token the room now holds this clone's lists under, kept in the clone's notes too (sentwith).
      [ "$SENTWITH" = "$yes" ] || { SENTWITH="$yes"; put "$c/sentwith" "$yes"; }
      # The room has every list sent in full now.
      while IFS="$TAB" read -r wt hash; do keep "$c/w/$wt.sent" "$hash"; done < "$TMP/full"
      LATER=$later
      if [ "$code" = 200 ]; then
        : > "$TMP/heard"
        slurp "$TMP/answer"
        lines_of answer
        for line in "${answer[@]}"; do
          case "$line" in
            "e$TAB"*)
              # e <who> <worktree> <reported> <since> <commits> <path>, the path last.
              rest="${line#e"$TAB"}"
              who="${rest%%"$TAB"*}"; rest="${rest#*"$TAB"}"
              other="${rest%%"$TAB"*}"; rest="${rest#*"$TAB"}"
              rest="${rest#*"$TAB"}"
              since="${rest%%"$TAB"*}"; rest="${rest#*"$TAB"}"
              ids="${rest%%"$TAB"*}"; rest="${rest#*"$TAB"}"
              printf 'e%s%s%s%s%s%s%s%s%s%s%s' "$TAB" "$who" "$TAB" "$other" "$TAB" "$since" "$TAB" "$ids" "$TAB" "$rest" "$NL"
              # And without the name, for the record.
              printf '%s%s%s%s%s%s%s%s' "$other" "$TAB" "$since" "$TAB" "$ids" "$TAB" "$rest" "$NL" >&3
              ;;
            "role$TAB"*) role="${line#role"$TAB"}" ;;
            "mode$TAB"*) mode="${line#mode"$TAB"}" ;;
            "version$TAB"*) ver="${line#version"$TAB"}" ;;
            "need$TAB"*) NEED="$NEED ${line#need"$TAB"}" ;;
          esac
        done > "$TMP/heard" 3> "$TMP/heard.k"
        # The answer as it came carries names: it is not kept past this pass.
        : > "$TMP/answer"
        NEED="${NEED//[!0-9a-f ]/}"
        if ! same_file "$TMP/heard" "$c/answer"; then
          # Everything heard of the others goes into the record too, without their names: what changed
          # since the last answer. That one is kept without names when the worker ends, so a new worker
          # records only what changed, not the whole room again (the review's P7).
          if ! same_file "$TMP/heard.k" "$c/heard.k"; then
            changes "$c/heard.k" "$TMP/heard.k" "clone-$CID" heard 1
            mv -f "$TMP/heard.k" "$c/heard.k"
          fi
          mv -f "$TMP/heard" "$c/answer"
          DIRTY=1
        fi
        keep "$c/etag" "$ver"
        note "$c/role" "${role//[!a-z]/}"
        note "$c/mode" "$mode"
      fi
      ;;
    400|404|413)
      # 404: a room from before 0.3.7, with no /presence yet (the second fix check). Either way the same
      # report would meet the same answer at every pass.
      stamp
      keep "$c/refused-at" "$NOW"
      if [ "$code" = 404 ]; then log "presence: the room cannot take reports yet (HTTP 404); sent again in an hour"
      else log "presence: the room refused this clone's report (HTTP $code); sent again in an hour"; fi
      ;;
    401)
      # Or the clone's yes left that folder while this report was on its way: an "off" there, which the server has heard
      # already (off_tell). The next pass goes by the yes there is now, another folder's, or ends where there is none.
      local still=''
      [ -f "$c/yes" ] && read -r still < "$c/yes"
      [ "$still" = "$yes" ] || return 0
      # The room does not know that folder's token any more. The folder's own listener finds out and
      # says so; until it is said yes again there, the clone is not given back to it.
      log "presence: the room refused the token this clone reports with"
      : 2>/dev/null > "$DATA/folders/$yes/refused"
      rm -f "$c/yes"
      exit 0
      ;;
  esac
  local was=''
  [ -f "$c/code" ] && read -r was < "$c/code"
  if [ "$code" != "$was" ]; then
    log "presence: the room answered HTTP ${code:-none} for $n of $(grep -c '' "$TMP/wts") worktree(s)"
    keep "$c/code" "$code"
  fi
}

# Waits for the program $1 while the table's time lasts (TABLE_FROM, TABLE_SECONDS), and ends it then.
waited() {
  while kill -0 "$1" 2>/dev/null; do
    if [ $(( SECONDS - TABLE_FROM )) -ge "$TABLE_SECONDS" ]; then kill "$1" 2>/dev/null; wait "$1" 2>/dev/null; return 1; fi
    sleep 0.2 2>/dev/null || sleep 1
  done
  wait "$1"
}

# The clone's co-change lists, from its own history (D46): RIGGS's lists, by partners.awk beside this
# script, given TABLE_SECONDS at most. Built again when the base moves, but at most once a day
# (TABLE_MINUTES): the lists hardly change between fetches, and a history with one big commit can keep
# a core busy for minutes (the review's P4). At the lowest priority where nice exists. One that ran out
# of time or failed is tried again a day later too, so a project too big for it costs nothing more.
table() {
  local head='' at=0 ok='' nice=''
  [ -f "$c/table.head" ] && read -r head < "$c/table.head"
  [ "$head" = "$base" ] && return 0
  [ -f "$ROOT/scripts/partners.awk" ] || return 0
  stamp
  [ -f "$c/table.at" ] && read -r at < "$c/table.at"
  [[ $at =~ ^[0-9]+$ ]] || at=0
  [ $(( NOW - at )) -lt $(( TABLE_MINUTES * 60 )) ] && return 0
  keep "$c/table.at" "$NOW"
  command -v nice >/dev/null 2>&1 && nice='nice -n 19'
  TABLE_FROM=$SECONDS
  $nice git -C "$main" -c core.quotePath=off ls-tree -r --name-only "$base" > "$TMP/files" 2>/dev/null &
  if waited $!; then
    $nice git -C "$main" -c core.quotePath=off -c log.showRoot=true log --no-color --no-show-signature --no-renames --name-only --format=%x09 "$base" > "$TMP/history" 2>/dev/null &
    if waited $!; then
      LC_ALL=C $nice awk -f "$ROOT/scripts/partners.awk" part=1 "$TMP/files" part=2 "$TMP/history" > "$TMP/table" 2>/dev/null &
      waited $! && ok=1
    fi
  fi
  TABLE_TOOK=$(( SECONDS - TABLE_FROM ))
  rm -f "$TMP/history"
  if [ -z "$ok" ]; then
    rm -f "$TMP/table"
    log "presence: no co-change table for this clone after ${TABLE_TOOK} s; tried again in a day"
    return 0
  fi
  mv -f "$TMP/table" "$c/table"
  put "$c/table.head" "$base"
  record "clone-$CID" table "$base" "$TABLE_TOOK" "$(grep -c '' "$c/table")"
  DIRTY=1
}

# What each worktree is to be warned of (D46), from the room's answer: every other worktree's unmerged
# path whose commits this worktree's history does not have yet ("wip" never), as the file itself, and
# every file that usually changes together with it by this clone's table, unless this worktree changed
# it itself. Nothing in it is a path that cannot be printed. One line each, the edited file first:
#   <file> <other file> same|co <commits> <since, s> <other worktree> <who>
warnings() {
  local wt hash head gd mh key cov line all
  [ -d "$c/warn" ] || mkdir "$c/warn" 2>/dev/null || return 0
  slurp "$TMP/wts"
  lines_of all
  for line in "${all[@]}"; do
    wt="${line%%"$TAB"*}"; line="${line#*"$TAB"}"
    hash="${line%%"$TAB"*}"; line="${line#*"$TAB"}"
    head="${line%%"$TAB"*}"; gd="${line#*"$TAB"}"
    if [ ! -s "$c/answer" ]; then : > "$c/warn/$wt"; continue; fi
    # The commits this worktree has: its own, the base's, and the other side of a merge under way.
    mh=''
    [ -f "$gd/MERGE_HEAD" ] && read -r mh < "$gd/MERGE_HEAD"
    key=''
    [ -f "$c/w/$wt.rk" ] && IFS= read -r key < "$c/w/$wt.rk"
    if [ "$key" != "$head $base $mh" ]; then
      git -C "$main" rev-list $head $base $mh > "$c/w/$wt.r" 2>/dev/null || : > "$c/w/$wt.r"
      keep "$c/w/$wt.rk" "$head $base $mh"
    fi
    # The cover's file by its name in the environment: a path given with -v loses its backslashes.
    AISLE_COV="$TMP/cov" LC_ALL=C awk -v me="$wt" '
      BEGIN {
        T = sprintf("%c", 9); FS = T; ne = 0; nw = 0; nt = 0
        # What a printed path or name may never hold: a quote, a backslash, a dollar, a backquote.
        BAD[1] = sprintf("%c", 34); BAD[2] = sprintf("%c", 92); BAD[3] = sprintf("%c", 36); BAD[4] = sprintf("%c", 96)
      }
      function unsafe(s,   i) { if (s ~ /[[:cntrl:]]/) return 1; for (i = 1; i <= 4; i++) if (index(s, BAD[i])) return 1; return 0 }
      function clean(s,   i, at) { gsub(/[[:cntrl:]]/, "", s); for (i = 1; i <= 4; i++) while ((at = index(s, BAD[i])) > 0) s = substr(s, 1, at - 1) substr(s, at + 1); return s }
      part == 1 { have[substr($0, 1, 12)] = 1; next }
      part == 2 { if ($1 == "f") mine[$3] = 1; next }
      part == 3 {
        # e <who> <worktree> <since> <commits> <path>
        if ($1 != "e" || NF != 6 || $3 == me || unsafe($6)) next
        if ($3 !~ /^[0-9a-f]+$/ || $4 !~ /^[0-9]+$/ || $5 !~ /^[0-9a-z,+]+$/) next
        n = split($5, x, ",")
        live = 0
        for (i = 1; i <= n; i++) if (x[i] != "+" && (x[i] == "wip" || !(substr(x[i], 1, 12) in have))) live = 1
        if (!live || (($6, $5) in seen)) next
        seen[$6, $5] = 1
        ne++
        ec[ne] = $6
        who = clean($2)
        er[ne] = $5 T $4 T $3 T (who == "" ? "someone" : who)
        if (!($6 in mine)) want[$6] = 1
        next
      }
      {
        # The table: a file, and one of its 10 best partners. Coupled either way round.
        if (!($1 in files)) { files[$1] = 1; nt++ }
        if ($2 in want) g[$2] = g[$2] T $1
        if ($1 in want) g[$1] = g[$1] T $2
      }
      END {
        for (e = 1; e <= ne; e++) {
          c = ec[e]
          print c T c T "same" T er[e]
          if (!(c in g)) continue
          m = split(substr(g[c], 2), gs, T)
          for (i = 1; i <= m; i++) {
            if (gs[i] == c || ((gs[i], e) in done) || unsafe(gs[i])) continue
            done[gs[i], e] = 1
            if (!(gs[i] in warned)) { warned[gs[i]] = 1; nw++ }
            print gs[i] T c T "co" T er[e]
          }
        }
        printf "%d%s%d", nw, T, nt > ENVIRON["AISLE_COV"]
      }' part=1 "$c/w/$wt.r" part=2 "$c/w/$wt" part=3 "$c/answer" part=4 "$tablefile" > "$c/warn/$wt.$$" || continue
    mv -f "$c/warn/$wt.$$" "$c/warn/$wt"
    # How much of the tree it covers, to see a file everything changes with.
    cov=''
    [ -f "$TMP/cov" ] && IFS= read -r cov < "$TMP/cov"
    record "clone-$CID" cover "$wt" "${cov%%"$TAB"*}" "${cov#*"$TAB"}"
  done
}

# The two names "Your setup" shows for the folder that said yes, on its person's own page only (D151, job f33):
# the folder's own name, the last part of its path, and, for a git checkout, its repository's name, the last part of
# its origin remote's address without ".git". Never the path, the remote's address, its host, its owner or a user
# name in it. Each without control characters, trimmed, at most 100 characters; "." and ".." are no name. By bash
# alone: the one program is the git that reads the remote, once per yes and when the clone's git config changes.
name_clean() {
  local s="$1"
  s="${s//[[:cntrl:]]/}"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s:0:100}"
  s="${s%"${s##*[![:space:]]}"}"
  case "$s" in .|..) s='' ;; esac
  CN="$s"
}
# A path's last part, into CN, cleaned. Its backslashes are made slashes first (slashes_of).
slashes_of() {
  local b
  [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
  IFS= read -r -d '' b < "$DATA/backslash"
  SO="$1"
  [ -n "$b" ] && SO="${SO//"$b"//}"
}
last_part() {
  local p
  slashes_of "$1"
  p="$SO"
  while [ "${p%/}" != "$p" ]; do p="${p%/}"; done
  name_clean "${p##*/}"
}
# A remote's address ($1) to its repository's name, into RN: "https://user@host/owner/repo.git", "git@host:owner/repo",
# "ssh://host:22/repo/", "file:///srv/repo.git" and "C:/repos/repo" all give "repo". An address with no path after its
# host ("https://host", "git@host:") gives none, so a host never passes for a name.
repo_name_of() {
  local u p re
  RN=''
  slashes_of "$1"
  u="${SO%%[?#]*}"
  while [ "${u%/}" != "$u" ]; do u="${u%/}"; done
  re='^[A-Za-z][A-Za-z0-9+.-]*://[^/]*(/.*)?$'
  if [[ $u =~ $re ]]; then p="${BASH_REMATCH[1]}"
  else
    re='^[A-Za-z]:/'
    if [[ $u =~ $re ]]; then p="$u"
    else
      re='^[^/]*:'
      if [[ $u =~ $re ]]; then p="${u#*:}"; else p="$u"; fi
    fi
  fi
  [ -n "$p" ] || return 0
  last_part "$p"
  CN="${CN%.git}"
  name_clean "$CN"
  RN="$CN"
}
# The names of this clone's yes ($1, its folder's key; $2 the clone's main worktree, $3 its git folder) into NAME_F
# and NAME_R, kept in the clone's notes ($c/names: the key, the folder's name and the repository's name, a tab
# between) until the yes or the clone's git config changes, so a pass starts no program for them.
names_of_yes() {
  local y="$1" main="$2" common="$3" kept='' rest p=''
  NAME_F='' NAME_R=''
  if [ -f "$c/names" ] && [ ! "$common/config" -nt "$c/names" ]; then
    IFS= read -r kept < "$c/names"
    if [ "${kept%%"$TAB"*}" = "$y" ]; then
      rest="${kept#*"$TAB"}"
      NAME_F="${rest%%"$TAB"*}"
      NAME_R="${rest#*"$TAB"}"
      return 0
    fi
  fi
  [ -f "$DATA/folders/$y/path" ] && IFS= read -r p < "$DATA/folders/$y/path"
  CN=''
  [ -n "$p" ] && last_part "$p"
  NAME_F="${CN//"$TAB"/}"
  repo_name_of "$(git -C "$main" remote get-url origin 2>/dev/null)"
  NAME_R="${RN//"$TAB"/}"
  keep "$c/names" "$y$TAB$NAME_F$TAB$NAME_R"
}

# One pass of the worker: every worktree of the clone looked at, one report, and, when anything it
# depends on moved, the warnings worked out again.
pass() {
  local common salt yes='' main='' line w='' base='' r='' shallow='' repo='' first f id wts='' tablefile=/dev/null idx='' wl
  DIRTY=''
  # Its notes deleted under it: it ends, and makes none of them again.
  [ -s "$c/common" ] || exit 0
  read -r common < "$c/common"
  read -r salt < "$c/salt"
  read -r yes < "$c/yes"
  if [ ! -s "$DATA/folders/$yes/token" ]; then rm -f "$c/yes"; return 0; fi
  header_of "$DATA/folders/$yes"
  # The yes moved to another folder of the clone: the token reported with before gives its lists up,
  # or the room hears every worktree twice for a day, the stopped one too. Also when it moved while no
  # worker ran: the token comes from the clone's notes then (worker_main).
  if [ -n "$SENTWITH" ] && [ "$SENTWITH" != "$yes" ]; then give_up "$SENTWITH" "$c"; SENTWITH=''; rm -f "$c/sentwith"; fi
  # The worktree list is read again when a worktree was added or removed (its folder under the clone's
  # git folder changed), and once every LOOK_EVERY seconds: a program less in most passes.
  if [ ! -s "$TMP/wl" ] || [ "$common/worktrees" -nt "$TMP/wl" ] || [ "$NOW" -ge "$WL_DUE" ]; then WL_DUE=$(( NOW + LOOK_EVERY )); line=new; fi
  if [ ! -d "$common" ] || { [ "$line" = new ] && ! git -C "$common" worktree list --porcelain > "$TMP/wl" 2>/dev/null; }; then
    log "presence: the clone at $common is gone; asked again in a day"
    stamp
    keep "$c/gone" "$NOW"
    rm -f "$c/yes"
    exit 0
  fi
  [ -f "$c/gone" ] && rm -f "$c/gone"
  slurp "$TMP/wl"
  lines_of wl
  for line in "${wl[@]}"; do
    case "$line" in "worktree "*) main="${line#worktree }"; break ;; esac
  done
  # The base: what the clone merges into. Its own setting first, then the remote's default branch. The
  # name is looked up once, and again when the clone's settings change; where it points, every pass.
  [ -f "$c/base-ref" ] && [ ! "$common/config" -nt "$c/base-ref" ] && read -r r < "$c/base-ref"
  [ -n "$r" ] && { base=$(git -C "$main" rev-parse -q --verify "$r^{commit}" 2>/dev/null) || base=''; }
  if [ -z "$base" ]; then
    for r in $(git -C "$main" config --get aisle.base 2>/dev/null) origin/HEAD origin/main origin/master; do
      base=$(git -C "$main" rev-parse -q --verify "$r^{commit}" 2>/dev/null) && break
      base=''
    done
    [ -n "$base" ] && keep "$c/base-ref" "$r"
  fi
  # A shallow clone has no history to tell a change from the base by.
  [ -f "$common/shallow" ] && shallow=1
  [ -s "$c/repo" ] && read -r repo < "$c/repo"
  if [ -z "$repo" ]; then
    # A clone with no commit yet has no name for the project: it rests, below, as one with no base.
    first=$(git -C "$main" rev-list --max-parents=0 HEAD 2>/dev/null | tail -n 1)
    if [ -n "$first" ]; then
      repo=$(printf 'aisle-repo:%s' "$first" | sha | cut -c1-32)
      keep "$c/repo" "$repo"
    fi
  fi
  [ -d "$c/w" ] || mkdir "$c/w" 2>/dev/null || exit 0
  # This pass's time, for when each worktree last moved (active, chosen).
  stamp
  PASS_AT=$NOW
  COVERED='' INDEX='' WTS='' ACTS='' IDS='' EDITED='' STOPS='' CURRENT=''
  # The worktrees an edit hook said Claude was about to edit a file in since the last pass (presence_note):
  # each moved now, though its git status may not show it (a file already not committed, a new one).
  if [ -s "$c/edited" ] && mv -f "$c/edited" "$TMP/edited" 2>/dev/null; then slurp "$TMP/edited"; EDITED="$NL$SL$NL"; fi
  # No worktree is left at rest (look) in this pass when the base moved, when one was added or removed (git's
  # folder of them changed: one removed and made again at its path is a new one), when a folder said stop or yes (every
  # version's stop writes $DATA/yes, after the note that it stopped), or when the clock went back. The mark those two
  # times are read against is made only then, before the looks: they see what came before it, and what comes after it
  # is newer, so the next pass sees that. A quiet pass pays two tests for all the worktrees together.
  if [ "$base" != "$REST_BASE" ] || [ "$PASS_AT" -lt "$REST_AT" ] || [ ! "$common/worktrees" -ot "$TMP/awake" ] || [ ! "$DATA/yes" -ot "$TMP/awake" ]; then
    : 2>/dev/null > "$TMP/awake"
    REST=()
  fi
  REST_BASE="$base" REST_AT=$PASS_AT WT_N=0
  # One record each, from its "worktree" line to the next one's: the empty lines between them are gone.
  w=''
  for line in "${wl[@]}"; do
    case "$line" in
      "worktree "*) [ -n "$w" ] && look "$w"; w="${line#worktree }" ;;
      bare|prunable*) w='' ;;
    esac
  done
  [ -n "$w" ] && look "$w"
  # What each has in the lists, in git's order, joined at once: added to each list a worktree at a time, as before, the
  # lists of 185 were copied whole at each, 0.1 s of a pass.
  printf -v CURRENT '%s' "${IN_CURRENT[@]:0:WT_N}"
  printf -v STOPS '%s' "${IN_STOPS[@]:0:WT_N}"
  printf -v COVERED '%s' "${IN_COVERED[@]:0:WT_N}"
  printf -v INDEX '%s' "${IN_INDEX[@]:0:WT_N}"
  printf -v WTS '%s' "${IN_WTS[@]:0:WT_N}"
  printf -v IDS '%s' "${IN_IDS[@]:0:WT_N}"
  printf -v ACTS '%s' "${IN_ACTS[@]:0:WT_N}"
  printf '%s' "$WTS" > "$TMP/wts"
  printf '%s' "$ACTS" > "$TMP/act"
  # The worktrees an edit is heard from: in the list the edit hook reads first.
  slurp "$c/covered"
  if [ ! -f "$c/covered" ] || [ "$SL" != "${COVERED%"$NL"}" ]; then
    put "$c/covered" "$COVERED"
    yes_index
  fi
  # The clone's worktrees now, those that said stop too, as known spells them: the ones an edit is matched
  # to (worktree_of). known keeps every worktree it ever had.
  slurp "$c/current"
  if [ ! -f "$c/current" ] || [ "$SL" != "${CURRENT%"$NL"}" ]; then put "$c/current" "$CURRENT"; fi
  # And how an edit hook finds its own worktree's warnings: by the letters of its root.
  [ -d "$c/warn" ] || mkdir "$c/warn" 2>/dev/null || exit 0
  slurp "$c/warn/index"
  if [ ! -f "$c/warn/index" ] || [ "$SL" != "${INDEX%"$NL"}" ]; then put "$c/warn/index" "$INDEX"; DIRTY=1; fi
  # A shallow clone, or one with no base branch, has nothing to tell the room: no change of it can be
  # told from a base, so no list is made and no warning can be worked out. Its worktrees are covered for
  # edits (above), and the worker ends rather than ask the room every pass for the others' lists, names
  # and all, for nothing. The next hook looks again in a day, or at once after a new yes. Lists it sent
  # before, when it had a base, are given up. So does a clone with no commit yet, which went round every
  # pass, a few git programs each time, for 12 hours after its last use (the second fix check).
  if [ -z "$base" ] || [ -n "$shallow" ] || [ -z "$repo" ]; then
    for f in "$c"/w/*.sent; do [ -f "$f" ] && { give_up "$yes" "$c"; rm -f "$c"/w/*.sent "$c/sentwith"; break; }; done
    stamp
    keep "$c/rest" "$NOW"
    if [ -n "$shallow" ]; then f='a shallow clone'; elif [ -z "$repo" ]; then f='no commit yet'; else f='no base branch'; fi
    log "presence: worker $$ ends: $f, so no unmerged change can be told; looked at again in a day"
    exit 0
  fi
  # A worktree that is gone is forgotten here too: looked for when the worktrees are not the last pass's,
  # as each file's test costs a system call, and the clone's notes hold some 500 files on Ofir's PC.
  wts="$WTS"
  if [ "$IDS" != "$FORGOT" ]; then
    for f in "$c"/w/* "$c"/warn/*; do
      case "$f" in */"*") continue ;; esac
      id="${f##*/}"
      id="${id%%.*}"
      [ "$id" = index ] && continue
      case "$NL$wts" in *"$NL$id$TAB"*) ;; *) rm -f "$f" ;; esac
    done
    FORGOT="$IDS"
  fi
  # Nothing is sent once the notes went in the middle of this pass.
  [ -s "$c/common" ] || exit 0
  # And the yes folder's two names, for its person's own "Your setup" (D151).
  names_of_yes "$yes" "$main" "$common"
  chosen
  report
  if [ -n "$NEED" ]; then
    for id in $NEED; do rm -f "$c/w/$id.sent"; done
    report
  fi
  # What one report could not hold goes right after it, a few reports a pass: the room counts 20 a minute.
  for id in 1 2 3 4 5 6; do
    [ "$LATER" -gt 0 ] || break
    log "presence: $LATER worktree(s) more than one report holds; they go in the next"
    report
  done
  [ -n "$base" ] && [ -z "$shallow" ] && table
  # The newest table, though the base may have moved since (it is built at most once a day); the
  # record says which base it was built from.
  [ -s "$c/table" ] && [ -n "$base" ] && tablefile="$c/table"
  [ -f "$c/warn/.made" ] || DIRTY=1
  if [ -n "$DIRTY" ]; then
    warnings
    : > "$c/warn/.made"
  fi
}

# What the room said of the others, their names with it, is kept only while the worker runs: when it
# ends, for whatever reason, it goes, and the next worker asks the room afresh. So does what a pass heard
# and has not kept yet (tmp/heard, its names too, and tmp/heard.k): a worker killed hard leaves its scratch
# folder, and as first written they stayed past the next chat start (the 0.3.26 review's promise:2).
forget_heard() {
  local f gone=()
  for f in "$c"/warn/*; do [ -f "$f" ] && [ "${f##*/}" != index ] && gone+=("$f"); done
  rm -f "$c/answer" "$c/etag" "$c/warn/.made" "$c/tmp/answer" "$c/tmp/heard" "$c/tmp/heard.k" "${gone[@]}"
}
# And for a clone whose worker was killed hard and that may never be used again: it goes once no
# worker runs for it (a worker being started has its lock and no pid yet, and is left alone).
forget_stale() {
  local c pid
  for c in "$DATA"/clones/*; do
    { [ -f "$c/answer" ] || [ -s "$c/tmp/answer" ] || [ -f "$c/tmp/heard" ] || [ -f "$c/tmp/heard.k" ]; } || continue
    pid=''
    if [ -d "$c/lock" ]; then
      [ -f "$c/lock/pid" ] && read -r pid < "$c/lock/pid"
      { [ -z "$pid" ] || worker_lives "$pid" "$c"; } && continue
    fi
    forget_heard
  done
}

# Is this copy of the plugin gone, replaced or switched off since the worker started? No hook would
# ever run again to tell it to stop, and it would go on telling the room for up to 12 hours (the
# review's P3). Bash's own tests and reads only, once a pass. Sets GONE to why.
plugin_place() {
  local r b='' m p
  PKEY=''
  SETTINGS="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/settings.json"
  [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
  IFS= read -r -d '' b < "$DATA/backslash"
  r="$ROOT"
  [ -n "$b" ] && r="${r//"$b"//}"
  r="${r%/}"
  # Installed, it lives in .../plugins/cache/<marketplace>/<plugin>/<version>, and is switched off as
  # "<plugin>@<marketplace>": false in the person's settings.
  r="${r%/*}"; p="${r##*/}"; r="${r%/*}"; m="${r##*/}"; r="${r%/*}"
  [ "${r##*/}" = cache ] || return 0
  case "$p$m" in *[!A-Za-z0-9._-]*|'') return 0 ;; esac
  PKEY="$p@$m"
}
plugin_gone() {
  local m='' v='' s='' re
  GONE=''
  [ -f "$SELF" ] || { GONE='the plugin was removed'; return 0; }
  # Rolled back (D84): every hook now runs the copy installed now, a lower one, and its worker_up starts
  # that copy's worker. As first written, a worker of a newer copy rolled back went on telling the room for
  # as long as the clone was in use (the combo review's merge:0). A copy set aside by an update keeps its
  # worker until the newer copy's takes the lock over (rolled_back).
  rolled_back && { GONE='this copy of the plugin was set aside, and no newer copy is installed (a rollback)'; return 0; }
  slurp "$ROOT/.claude-plugin/plugin.json"
  m="$SL"
  re='"version" *: *"([^"]*)"'
  [[ $m =~ $re ]] && v="${BASH_REMATCH[1]}"
  [ "$v" = "$VER" ] || { GONE="the plugin here is now ${v:-gone}, not $VER"; return 0; }
  { [ -n "$PKEY" ] && [ -f "$SETTINGS" ]; } || return 1
  slurp "$SETTINGS"
  s="$SL"
  re="$q${PKEY//./[.]}$q *: *false"
  [[ $s =~ $re ]] && { GONE='the plugin was switched off'; return 0; }
  return 1
}

# What a worker writes into a lock that it takes over goes by way of "take", its own mark in there: a lock
# that went away took the mark along, so nothing of this lands in one that another worker has made since.
lock_put() { printf '%s' "$2" > "$c/lock/take/$1" && mv -f "$c/lock/take/$1" "$c/lock/$1"; }
# A worker from an older copy of the plugin holds the clone's lock, pid $1: this worker takes the lock over
# while the old one still runs, tells it to stop, and starts once it has ended, at its next look. An old
# worker's exit removes the lock only when it is still its own, so the lock is never free in between, and
# a hook of a chat still on the older copy, which starts a worker of its own whenever the lock is free,
# finds this one in it and starts none. As first written, the lock was free for a moment when the old
# worker ended, the old chat's next hook started an old worker again, and a computer where an old chat was
# in use kept the old worker and its CPU cost (the combo review's upgrade:1). So this worker's pid comes
# first and "stop" after it: a worker up to 0.3.39 looks for nothing but "stop", a later one at the pid too,
# and each leaves a lock with another's pid where it is. The copy comes last: the old one's stands there
# until then, and this worker, killed before its pid is in, leaves a lock that says who holds it.
# One worker takes over ("take"), and with that mark in, it looks once more whose lock it is. It ends when
# the clone stops saying yes, or where the lock's worker is no older one or is taken over already. Fails
# when the lock went away or changed hands meanwhile (its worker ended by itself just then, or an older
# copy's hook had said "stop"), and at first when no copy is in it: a worker up to 0.3.39 writes its own a
# moment after its pid. One with none in ten looks counts as an old one's.
# The mark says whom it waits for and who waits ("old", two pids), before the lock says anything of either. This
# worker killed hard on the way leaves that behind, and the next one goes on in its place: with $2, its pid in the
# lock, or where its mark alone is there. Before, the next one threw the lock away, "stop" and all, and an old
# worker up to 0.3.39, which looks for nothing else, ran on beside it for as long as the clone was used (lt3).
# Two that go on at once wait for the same old one: the last pid in the lock stays, the other ends at its next look.
# It looks every second for as long as the old one's longest pass, its table and its sleep,
# counted in its own seconds of sleep, not by the clock. It first gave up by bash's SECONDS, which
# counts the time a computer sleeps: a takeover begun just before the lid closed was past its time on
# waking, took the stop away before the old worker had seen it, and both ran and reported until the clone
# was unused for 12 hours (the 0.3.26 review's shells:1). And past that time it does not give up while the
# old pid is still a worker of this clone (a pass longer still: 0.3.25 took 233 s a pass over a worktree with
# 3,000 files not committed, on bash 5.2), only after an hour more of looks, every 10 s: one that has not
# ended by then is stuck.
take_over() {
  local old="$1" from="${2:-$1}" v='' made='' was='' taker='' turns looks=360
  if [ "$from" = "$old" ]; then
    [ -f "$c/lock/ver" ] && read -r v < "$c/lock/ver"
    [ -n "$v" ] || [ "$looked" -ge 10 ] || return 1
    older "$v" "${VER:-0.0.0}" || exit 0
    if mkdir "$c/lock/take" 2>/dev/null; then made=1
    else
      # No folder: the lock went away, or something that is no mark has its name, and goes.
      [ -d "$c/lock/take" ] || { rm -f "$c/lock/take" 2>/dev/null; return 1; }
      [ -f "$c/lock/take/old" ] && read -r was taker < "$c/lock/take/old"
      { [ "$was" = "$old" ] && { [ "$taker" = "$$" ] || ! worker_lives "$taker" "$c"; }; } || exit 0
    fi
  fi
  printf '%s %s%s' "$old" "$$" "$NL" > "$c/lock/take/old"
  # The version once more, now that the mark is in. Another one there by now is that of a worker of this copy that was
  # just done with its own take-over: taken over all the same, it lost its "stop", ran on, and this one waited for it.
  was=''
  [ -f "$c/lock/ver" ] && read -r was < "$c/lock/ver"
  { [ -z "$made" ] || [ "$was" = "$v" ]; } && lock_held "$from" && lock_put pid "$$$NL" || { [ -z "$made" ] || rm -rf "$c/lock/take"; return 1; }
  lock_put stop ''
  lock_put ver "${VER:-0.0.0}"
  log "presence: worker $$ takes the lock over from worker $old of the plugin's ${v:-older copy}, and starts once that one ends"
  turns=$(( 5 * every + TABLE_SECONDS + ${AISLE_LONGEST_PASS:-300} ))
  while worker_lives "$old" "$c"; do
    if [ ! -f "$c/yes" ] || [ ! -s "$c/common" ]; then
      lock_held && rm -rf "$c/lock"
      exit 0
    fi
    # A "stop" that could not be put there (a full disk) is said again: one up to 0.3.39 ends by nothing else.
    [ -e "$c/lock/stop" ] || { lock_held && lock_put stop ''; }
    if [ "$turns" -gt 0 ]; then turns=$(( turns - 1 )); sleep 1
    elif ! a_worker "$old"; then break
    elif [ "$looks" -gt 0 ]; then looks=$(( looks - 1 )); sleep 10
    else
      log "presence: worker $old of the plugin's ${v:-older copy} has not ended an hour past its longest pass, so worker $$ starts anyway"
      break
    fi
  done
  lock_held || return 1
  # The mark first: with it gone nobody can put a "stop" there any more.
  rm -rf "$c/lock/take" "$c/lock/stop"
  return 0
}
# Is pid $1 still a worker of this clone (or of the one named $2): its command line listen.sh's --worker with
# that clone's notes? A pid goes to another program once its own has ended. /proc in Git Bash and on Linux, read in
# one block: bash drops the NUL that ends each word (and its warning that it did), and the words run together, which
# the tests below still find. The edit hook asks this too (worker_lives): bash 5.2 and newer start no process for it,
# an older one forks once. ps elsewhere (a Mac). A command line that cannot be read counts as a worker's: take_over
# looks at it again 10 s later, and the hour's limit stays. Of a program this one may not ask (run as administrator,
# or suspended) Windows gives the name of bash and nothing behind it.
a_worker() {
  local a=''
  if [ -r "/proc/$1/cmdline" ]; then { a=$(<"/proc/$1/cmdline"); } 2>/dev/null
  else a=$(ps -p "$1" -o args= 2>/dev/null); fi
  case "$a" in
    ''|*--worker*"${2:-$CID}"*) return 0 ;;
    */bash|*bash.exe) [ -e "/proc/$1/winpid" ] ;;
    *) return 1 ;;
  esac
}

# The lock's copy and pid, this worker's: each written whole (put), the copy first. A hook of any copy
# that reads them meanwhile sees the old pair, the old pid with this copy, or the new pair, never an empty
# copy beside a live pid: copies up to 0.3.39 take an empty one for older and stop the worker. As first
# written (pid, then the copy, each truncated first), a 0.3.24 hook stopped this copy's worker the second
# it started (CI run 51131607428, lv1).
lock_mine() {
  put "$c/lock/ver" "${VER:-0.0.0}"
  put "$c/lock/pid" "$$$NL"
}
# Is the lock still this worker's (or, with $1, that of the worker with this pid)? One read, no program. The
# two mv runs of lock_mine take about 0.1 s in Git Bash, and an old worker that ends in that gap removes the
# whole lock by its EXIT trap (its pid was still there): this worker then ran with no lock, and the next hook
# started a second one beside it, both for up to 12 hours (the 0.3.40 reader's FIX on lv1). So the worker
# looks right after writing it, and at every pass.
lock_held() {
  local p=''
  [ -f "$c/lock/pid" ] && read -r p < "$c/lock/pid"
  [ "$p" = "${1:-$$}" ]
}
# One look at the clone's lock. Yes: it is this worker's now. No: it went away while it was looked at, or is
# just being written, so worker_main looks again. A worker that finds another there that stays (one of this
# copy or a newer one, or one that takes the lock over already) ends. As first written it ended as well when
# the lock went away, and the clone had no worker until the next hook, or an old one again, started by an
# old chat's (lt2: seen in the whole suite of 0.3.48).
lock_look() {
  local pid='' old='' taker=''
  if ! mkdir "$c/lock" 2>/dev/null; then
    [ -f "$c/lock/pid" ] && read -r pid < "$c/lock/pid"
    if [ -n "$pid" ] && [ "$pid" != "$$" ] && worker_lives "$pid" "$c"; then take_over "$pid" || return 1
    else
      # A lock with no worker behind it was left by one that was killed. One being taken right now has no
      # pid in it yet, for a moment, so a lock without one is left alone until it is a minute old, or had
      # none in ten looks.
      [ -n "$pid" ] || [ "$looked" -ge 10 ] || [ -n "$(find "$c/lock" -maxdepth 0 -mmin +1 2>/dev/null)" ] || return 1
      # Killed as it took the lock over from an older one, which may run still: this one goes on with that.
      [ -n "$pid" ] && [ -f "$c/lock/take/old" ] && read -r old taker < "$c/lock/take/old"
      if [ -n "$old" ] && [ "$old" != "$$" ] && worker_lives "$old" "$c"; then take_over "$old" "$pid" || return 1
      else
        rm -rf "$c/lock"
        mkdir "$c/lock" 2>/dev/null || return 1
      fi
    fi
  fi
  lock_mine
  lock_held
}

# Does this clone's folder take a file, written and moved into place as the lock's are (put)?
takes_file() {
  local r=0
  put "$c/try.$$" 1 2>/dev/null || r=1
  rm -f "$c/try.$$" "$c/try.$$.$$" 2>/dev/null
  return "$r"
}

worker_main() {
  local start took warm='' every="${AISLE_PASS_SECONDS:-40}" idle="${AISLE_IDLE_MINUTES:-720}" beat_due=0 looked=0
  # How long a quiet worktree's git status, and the worktree list, are kept before git is asked again (pass).
  LOOK_EVERY="${AISLE_LOOK_SECONDS:-$(( 10 * every ))}"
  WL_DUE=0
  TABLE_SECONDS="${AISLE_TABLE_SECONDS:-300}"
  TABLE_MINUTES="${AISLE_TABLE_MINUTES:-1440}"
  # The clone's notes: global, so the functions below and the exit trap all see it.
  c="$1"
  CID="${c##*/}"
  cd / || exit 0
  [ -s "$c/common" ] || exit 0
  # A lock that went away is free, so it is looked at again at once; one that is still there, a second later.
  until lock_look; do
    looked=$(( looked + 1 ))
    [ "$looked" -lt 30 ] || exit 0
    # A folder that takes no file (a full disk, a shut folder) takes no lock either. Tried all the same, that
    # was half a minute of looks for each edit's worker, all of them at once (lt3); the next edit starts one again.
    [ "$looked" -gt 1 ] || takes_file || exit 0
    [ ! -d "$c/lock" ] || sleep 1
  done
  # A worker killed hard (a shutdown, Task Manager) leaves what it heard behind, names and all, so the
  # next one clears it first. Its scratch files live in the clone's own notes, and are cleared with it:
  # nothing is left in the system's temp folder, where nobody would look again (the review's P2).
  forget_heard
  TMP="$c/tmp"
  # The token the room holds this clone's lists under, as the last worker left it: when the clone's yes
  # moved while no worker ran, the first pass gives that token's lists up. As first written, a new worker
  # started with none, and the first token's lists, a worktree stopped since with them, stayed in the room
  # until 24 hours after its last report (the 0.3.26 review's promise:1).
  SENTWITH=''
  [ -f "$c/sentwith" ] && read -r SENTWITH < "$c/sentwith"
  FORGOT=-
  # No worktree rests before this worker's own first look at it (pass).
  REST=() REST_BASE='' REST_AT=0
  rm -rf "$TMP"
  mkdir "$TMP" || exit 0
  # Only in the worker itself. A job of its own killed at once after its fork, before its program starts
  # (the table's time limit, waited), runs this trap too, where $$ is still the worker's pid: it took the
  # live worker's lock, its scratch folder and what it heard away, and another worker started beside it
  # (found by the 0.3.26 final check; 20 kills in 20 on Git Bash 5.3). BASHPID is the process's own pid,
  # in bash 4 and newer; macOS's 3.2 has none, and its fork is a real one, microseconds before the program.
  # The body runs only when the test says yes, never when it fails: on Linux bash 5.2 and 5.3 the first
  # command of the trap, run in a child killed that early, exits 127 ("[" not found), and as first written
  # (`[ "$BASHPID" != "$$" ] || { ... }`) that took the lock away 20 times in 20 (the CI run of 2026-12-18).
  # And only while the lock is this worker's (lock_held): the scratch folder, the room's answer, its etag and
  # the warnings are the clone's, used by whichever worker holds the lock. As first written only the lock was
  # kept for its owner, and a worker that ended because another held it (its lock check, a newer copy's stop,
  # any exit of a pass a take-over overlapped) took the live worker's files away (the 0.3.40 reader on lv1, lv2).
  # One no worker holds at the end is cleared by the next worker's start and by the hooks' forget_stale.
  trap '[ "${BASHPID:-$$}" = "$$" ] && lock_held && { rm -rf "$TMP"; forget_heard; rm -rf "$c/lock"; }' EXIT
  log "presence: worker $$ started for $(cat "$c/common")"
  # Which copy of the plugin this worker is, in the record: a newer one may start on the same day.
  record "clone-$CID" version "${VER:-0.0.0}"
  plugin_place
  while :; do
    if [ ! -f "$c/yes" ]; then
      # The room forgets what this worker told it (the hook that took the yes away has most likely said
      # so already; once more costs nothing). A clone that says yes again later starts its record of
      # what it heard afresh.
      give_up "$SENTWITH" "$c"
      rm -f "$c/heard.k" "$c/sentwith"
      log "presence: worker $$ ends: the clone does not say yes"
      exit 0
    fi
    # Nothing is sent before the person has been told what it shares (above NEWS_LINE).
    if [ ! -f "$c/told" ]; then give_up "$SENTWITH" "$c"; rm -f "$c/sentwith"; log "presence: worker $$ ends: its person has not been told what it shares"; exit 0; fi
    # A lock that has gone, though this worker runs, is made again. One that another worker holds is left to it.
    lock_held || { mkdir "$c/lock" 2>/dev/null && lock_mine; }
    if [ -f "$c/lock/stop" ]; then log "presence: worker $$ ends: a newer copy of the plugin takes over"; exit 0; fi
    if ! lock_held; then log "presence: worker $$ ends: the lock is not its own"; exit 0; fi
    if plugin_gone; then log "presence: worker $$ ends: $GONE"; exit 0; fi
    # How old the last use is took a program (find) every pass. Now a file dated $idle minutes ago is made
    # once every 10 minutes (touch), and each pass compares the beat with it, in bash: the worker ends at
    # most 10 minutes past the 12 hours, and at once for a beat older still. Where touch cannot date a
    # file (a bash with no printf %()T), find asks every pass, as before.
    if [ "$SECONDS" -ge "$beat_due" ]; then
      beat_due=$(( SECONDS + 600 ))
      stamp
      took=''
      printf -v took '%(%Y%m%d%H%M.%S)T' $(( NOW - idle * 60 )) 2>/dev/null
      [ -n "$took" ] && touch -t "$took" "$TMP/idle.ref" 2>/dev/null
    fi
    if [ ! -f "$c/beat" ] || { [ -f "$TMP/idle.ref" ] && [ "$c/beat" -ot "$TMP/idle.ref" ]; } || { [ ! -f "$TMP/idle.ref" ] && [ -n "$(find "$c/beat" -mmin +"$idle" 2>/dev/null)" ]; }; then
      log "presence: worker $$ ends: nothing has used this clone for $idle minutes"
      exit 0
    fi
    # Once a day, the record's old days go.
    stamp
    forget_old_records
    start=$SECONDS
    TABLE_TOOK=0
    pass
    # The next pass waits at least three times as long as this one took, so a big project never keeps
    # more than a quarter of a core busy, and at most five times the usual wait. Building the table is
    # not counted: it happens once each time the base moves; nor is the first pass, which works out
    # everything once.
    took=$(( 3 * (SECONDS - start - TABLE_TOOK) ))
    [ -n "$warm" ] || { took=0; warm=1; }
    [ "$took" -gt $(( 5 * every )) ] && took=$(( 5 * every ))
    [ "$took" -gt "$every" ] || took=$every
    sleep "$took"
  done
}

if [ -n "$WORKER" ]; then
  worker_main "$WORKER"
  exit 0
fi

# A folder that said stop under 0.3.6 or before. That stop only let go of the chat that listened and kept
# the folder's yes ("answered"), so this copy would have taken it for a yes: listened there again, and
# had its clone tell the room (the second fix check). This copy never leaves a yes without the chat that
# listens ("helper"): a yes writes that first, a new chat replaces it, and a stop or a refusal removes
# both. So the first hook here, of whatever kind, finishes that stop as this copy's own does, and says
# nothing: listening stays off, and this worktree is left out of what its clone tells the room.
if [ -f "$FOLDER/answered" ] && [ ! -f "$FOLDER/helper" ]; then
  stop_here || exit 0
  log "a stop said here before 0.3.7 is kept: listening stays off, and this worktree is left out"
fi

# A worktree's id, as its clone's worker names it to the room, into W: found by the letters of its root
# ($1) in the index the worker keeps. Fails when the worker has not named it yet.
worktree_id() {
  local l rows
  W=''
  [ -f "$CLONE/warn/index" ] || return 1
  yes_key "$1"
  slurp "$CLONE/warn/index"
  lines_of rows
  shopt -s nocasematch
  for l in "${rows[@]}"; do [[ ${l%%"$TAB"*} == "$key" ]] && { W="${l#*"$TAB"}"; break; }; done
  shopt -u nocasematch
  [ -n "$W" ]
}

# The worktree a path ($1, spelled with slashes) is in (0.3.25): of the worktrees the clones that said yes
# have now, as their workers last saw them ("current"; before a worker's first pass, every one it knew),
# the one with the longest root that holds it, and still that worktree: the .git in its root names the
# git dir its worker found. Into WT (its root as git spells it), WID, WFOLDER, WGD, CID and CLONE, by bash
# alone; fails when none does. As first written it matched every worktree a worker had ever seen, so a
# folder of a worktree since removed, holding another repository now or none, had its files' paths sent
# under this project (the review's privacy claim F3). A worktree that said stop is found too, so its stop
# is kept. The desktop app starts a chat in one of its worktrees with
# CLAUDE_PROJECT_DIR set to the main folder (see in_worktree), and 0.3.24 took an edit's worktree from
# that: on Ofir's PC 381 of 384 edits (2026-10-17 to 10-20) went under the main folder's id, as paths
# that start .claude/worktrees/<name>/, so no warning and no live mark ever matched them; and a session
# that edits another worktree of the clone by its full path, as an agent does, went unheard (R27, Fault A).
worktree_of() {
  local f="$1" k l p id fo gd n hit len=0 rows g='' d oc="$CLONE" oi="$CID"
  WT='' WID='' WFOLDER='' WGD=''
  case "$f" in /[A-Za-z]/*) f="${f:1:1}:${f:2}" ;; esac
  for k in "$DATA"/clones/*/known; do
    { [ -f "$k" ] && [ -f "${k%/known}/yes" ]; } || continue
    d="${k%/known}"
    # "current" only when "known" is not newer: a worker of 0.3.24 adds a worktree it finds to "known" and
    # never writes "current", and an edit in a worktree made while one ran was matched to none (the combo
    # review's upgrade:2). This copy's pass adds a worktree to both, "current" last. A worktree since
    # removed is still kept out by the .git test below.
    [ -f "$d/current" ] && [ ! "$k" -nt "$d/current" ] && k="$d/current"
    slurp_big "$k"
    lines_of rows
    for l in "${rows[@]}"; do
      p="${l%%"$TAB"*}"
      n="$p"
      case "$n" in /[A-Za-z]/*) n="${n:1:1}:${n:2}" ;; esac
      [ "${#n}" -gt "$len" ] || continue
      hit=''
      # A drive letter means Windows, where a folder's name is the same in any case.
      case "$n" in [A-Za-z]:/*) shopt -s nocasematch ;; esac
      [[ $f == "$n"/* ]] && hit=1
      shopt -u nocasematch
      [ -n "$hit" ] || continue
      l="${l#*"$TAB"}"; id="${l%%"$TAB"*}"
      l="${l#*"$TAB"}"; fo="${l%%"$TAB"*}"; gd="${l#*"$TAB"}"
      len=${#n} WT="$p" WID="$id" WFOLDER="$fo" WGD="$gd" CLONE="$d"
    done
  done
  [ -n "$WT" ] || return 1
  CID="${CLONE##*/}"
  # A linked worktree's .git is a file, "gitdir: <its git dir>" (relative to the root when git was told
  # to); the main one's, the git dir itself.
  if [ -f "$WT/.git" ]; then
    slurp "$WT/.git"
    g="${SL%%"$NL"*}"
    case "$g" in "gitdir: "*) g="${g#gitdir: }" ;; *) g='' ;; esac
    case "$g" in ''|/*|[A-Za-z]:/*) ;; *) normal "$WT/$g"; g="$NORMAL" ;; esac
  elif [ -d "$WT/.git" ]; then g="$WT/.git"
  fi
  gd="$WGD"
  case "$g" in /[A-Za-z]/*) g="${g:1:1}:${g:2}" ;; esac
  case "$gd" in /[A-Za-z]/*) gd="${gd:1:1}:${gd:2}" ;; esac
  hit=''
  case "$gd" in [A-Za-z]:/*) shopt -s nocasematch ;; esac
  [ -n "$g" ] && [[ $g == "$gd" ]] && hit=1
  shopt -u nocasematch
  [ -n "$hit" ] && return 0
  WT='' WID='' WFOLDER='' WGD='' CID="$oi" CLONE="$oc"
  return 1
}

# D46: what another session has unmerged, on the file about to change or on one that usually changes
# together with it, from the warnings its clone's worker keeps for this worktree. Every edit and every
# warning goes into the record. The same file is always said; the co-change kind only while the room's
# test runs, for half of them by a frozen hash, and never in shadow. Each file is said once a chat for
# each kind, at most 3 in one line, and at most 10 co-change files a chat. Sets NOTE to what Claude is
# told, or nothing.
#
# One edit takes at most EDIT_CO co-change files new to the chat (the review's P1 left each one costing
# about 4 ms more, so 1,200 would reach the hook's 5 s). The rest wait for the chat's next edit of that
# file, in the same order. Which ones go first is set by the warnings' order alone, before any half is
# looked at, so the bound takes from both halves alike. 100 is above every edit of the project C1
# replayed (48 at most) and above any file there at its busiest moment (96), so on it the bound never
# changes what is recorded. The same file is never held back.
EDIT_CO=100
presence_note() {
  local w='' mode=shadow salt=- head=- said='' lines g c kind ids since other who
  local arm arms shown cos=0 nco=0 newco=0 what age same='' co='' cs='' ws='' one='' add='' recs=''
  NOTE=''
  [ -f "$CLONE/mode" ] && IFS="$TAB" read -r mode salt < "$CLONE/mode"
  [ -f "$CLONE/table.head" ] && read -r head < "$CLONE/table.head"
  # The worktree the edit is in, as worktree_of found it, else by its root. One its worker has not named
  # yet is recorded as -, so the record shows an edit that no warning could reach (0.3.25).
  W="$WID"
  if [ -z "$W" ] && ! worktree_id "$root"; then record "chat-$sid" edit - "${mode:-shadow}" "$rel"; return 0; fi
  w="$W"
  record "chat-$sid" edit "$w" "${mode:-shadow}" "$rel"
  # For its clone's worker: this worktree moved now (active), though no git status may show it yet.
  printf '%s%s' "$w" "$NL" 2>/dev/null >> "$CLONE/edited"
  [ -s "$CLONE/warn/$w" ] || return 0
  # A path that would need escaping is never in the warnings, so it is not looked for.
  case "$rel" in *"$bs"*|*"$q"*) return 0 ;; esac
  lines=$(grep -F -e "$rel$TAB" "$CLONE/warn/$w" 2>/dev/null) || return 0
  # What this chat was told already, a line each, and how many co-change files of them were shown.
  slurp "$DATA/said-warnings-$sid"
  said="${SL:+$SL$NL}"
  c="${TAB}co${TAB}1$NL"
  kind="${said//"$c"/}"
  cos=$(( (${#said} - ${#kind}) / ${#c} ))
  stamp
  # In the test, the half of every co-change file this worktree has not had yet, by one SHA-256 program
  # for all of them: one program for each once made such an edit wait 5 to 15 s (the review's P1). The
  # halves are kept for the worktree (they depend only on the salt, the worktree and the file), and each
  # is recorded below at once, so no file is hashed twice.
  arms="$NL"
  if [ "$mode" = test ]; then
    local n=0 k=0 took='' todo='' left out d cache='' kept="$CLONE/warn/$w.arms" files=()
    slurp "$kept"
    cache="${SL:+$SL$NL}"
    if [ "${cache%%"$NL"*}" = "$salt" ]; then arms="$NL${cache#*"$NL"}"; else cache=''; fi
    while IFS="$TAB" read -r g c kind ids since other who; do
      { [ "$g" = "$rel" ] && [ "$kind" = co ]; } || continue
      case "$NL$said" in *"$NL$c$TAB$kind$TAB"*) continue ;; esac
      # The files the loop below takes within this edit's bound, in its order.
      case "$NL$took" in *"$NL$c$NL"*) continue ;; esac
      [ "$k" -ge "$EDIT_CO" ] && break
      k=$(( k + 1 ))
      took="$took$c$NL"
      case "$arms" in *"$NL$c$TAB"*) continue ;; esac
      n=$(( n + 1 ))
      printf 'aisle-c2:%s:%s:%s' "$salt" "$w" "$c" > "$DATA/c2-$$-$n" || break
      files[n]="$DATA/c2-$$-$n"
      todo="$todo$c$NL"
    done <<< "$lines"
    if [ "$n" -gt 0 ]; then
      out=$(sha_files "${files[@]}" 2>/dev/null)
      # Deleting is the slow part on Windows (about 7 ms a file), so it happens after the hook is done.
      rm -f "${files[@]}" </dev/null >/dev/null 2>&1 &
      # One line a file, in the order given, the hash first; a line whose file name holds a backslash
      # (a Windows data folder) starts with one more character, which is dropped.
      left="$todo"
      todo=''
      while IFS= read -r d; do
        c="${left%%"$NL"*}"
        left="${left#*"$NL"}"
        d="${d#[!0-9a-f]}"
        d="${d:0:1}"
        case "$d" in [0-9a-f]) todo="$todo$c$TAB$d$NL" ;; esac
      done <<< "$out"
      arms="$arms$todo"
      if [ -n "$cache" ]; then printf '%s' "$todo" >> "$kept"; else printf '%s%s%s' "$salt" "$NL" "$todo" > "$kept"; fi
    fi
  fi
  while IFS="$TAB" read -r g c kind ids since other who; do
    [ "$g" = "$rel" ] || continue
    # Past this edit's bound, a co-change file new to the chat waits for its next edit of this file.
    [ "$kind" = co ] && [ "$newco" -ge "$EDIT_CO" ] && continue
    # Once a chat for each file of the others and each kind: the file itself is still said when the
    # chat comes to edit it, though a co-change warning named it before.
    case "$NL$said" in *"$NL$c$TAB$kind$TAB"*) continue ;; esac
    [ "$kind" = co ] && newco=$(( newco + 1 ))
    arm='-'
    shown=0
    if [ "$kind" = same ]; then shown=1
    elif [ "$mode" = test ]; then
      # The half, by the worktree and not the chat (C2): a collision belongs to a branch, so every chat
      # in one worktree gets the same half for the same file. $w is the worktree's id, as the worker
      # names it to the room.
      # The first hex digit of sha256("aisle-c2:<salt>:<worktree>:<file>"): 0-7 shown, 8-f not. A file
      # whose hash could not be made has no half ("-"), rather than one that would lean either way.
      case "$arms" in
        *"$NL$c$TAB"[0-7]"$NL"*) arm=shown ;;
        *"$NL$c$TAB"[89a-f]"$NL"*) arm=shadow ;;
        *) arm='-' ;;
      esac
      # Every one is recorded at its first edit, in either half, so the test loses none from one half
      # only (C2): past the 3 of a full line, or once the chat's 10 are used up, it is recorded as not
      # shown, and it is not said later in this chat.
      [ "$arm" = shown ] && [ "$nco" -lt 3 ] && [ "$cos" -lt 10 ] && shown=1
    fi
    # Into the record and the chat's notes together after the loop, each file opened once.
    recs="$recs$NOW${TAB}warn$TAB$w$TAB$kind$TAB$arm$TAB$mode$TAB$head$TAB$shown$TAB$other$TAB$ids$TAB$g$TAB$c$NL"
    said="$said$c$TAB$kind$TAB$shown$NL"
    add="$add$c$TAB$kind$TAB$shown$NL"
    [ "$shown" = 1 ] || continue
    case "$ids" in wip*) what='not committed yet' ;; *) what="commit ${ids%%,*}" ;; esac
    [[ $since =~ ^[0-9]+$ ]] || since=$NOW
    age=$(( NOW - since ))
    if [ "$age" -lt 3600 ]; then age="$(( age / 60 < 1 ? 1 : age / 60 )) min ago"
    elif [ "$age" -lt 172800 ]; then age="$(( age / 3600 )) h ago"
    else age="$(( age / 86400 )) days ago"; fi
    if [ "$kind" = same ]; then
      [ -n "$same" ] || same="AIsle: $who has an unmerged change on this file, $g ($what, $age). Look at that change first and keep yours small, or post in the room."
    else
      nco=$(( nco + 1 ))
      cos=$(( cos + 1 ))
      cs="$cs$NL$c"
      ws="$ws; $who on $c ($what, $age)"
      one="$who has an unmerged change on $c ($what, $age)"
    fi
  done <<< "$lines"
  if [ -n "$add" ]; then
    logto "chat-$sid" warn && printf '%s' "$recs" >> "$LOGF"
    printf '%s' "$add" >> "$DATA/said-warnings-$sid"
  fi
  if [ "$nco" = 1 ]; then
    c="${cs#"$NL"}"
    co="AIsle: $rel usually changes together with $c in this project's history, and $one. If your task needs $c too, look at that change first and keep yours small, or post in the room."
  elif [ "$nco" -gt 1 ]; then
    cs="${cs#"$NL"}"
    c="${cs%"$NL"*}"
    c="${c//"$NL"/, } and ${cs##*"$NL"}"
    co="AIsle: $rel usually changes together with $c in this project's history, and other sessions have unmerged changes on them: ${ws#; }. If your task needs them too, look at those changes first and keep yours small, or post in the room."
  fi
  NOTE="$same${same:+${co:+ }}$co"
}

# Live marks (D45): before Claude edits a file, tell the room which file, and hear who else is in it
# right now. Only in a folder that said yes to the room, or a worktree of a clone that did (D46), and
# only the path inside the project, never what is in the file. It never stands in the edit's way: a
# slow or absent room means it says nothing.
field tool_name; tool="$FV"
case "$tool" in
  Edit|Write|MultiEdit|NotebookEdit)
    [ "$event" = "PreToolUse" ] || exit 0
    [ -f "$DATA/yes" ] || yes_index
    field file_path; file="$FV"
    [ -z "$file" ] && { field notebook_path; file="$FV"; }
    [ -z "$file" ] && exit 0
    # Claude Code writes each backslash of a Windows path doubled, as JSON does; the awk call, made once
    # and kept, makes one without this file holding any.
    bs=''
    [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
    IFS= read -r -d '' bs < "$DATA/backslash"
    f="${file//"$bs$bs"/"/"}"
    # The edit's folder is the worktree its file is in, whatever folder the chat started in (0.3.25).
    if worktree_of "$f"; then dir="$WT"; FOLDER="$WFOLDER"; fi
    [ -f "$FOLDER/stopped" ] && exit 0
    # Told with this folder's own token when it said yes, else with its clone's.
    TOK="$FOLDER"
    if [ ! -f "$FOLDER/answered" ] || [ ! -s "$FOLDER/token" ]; then
      # A worktree worktree_of found is one of a clone that said yes, and did not say stop itself.
      [ -n "$WT" ] || covered_here || exit 0
      read -r y < "$CLONE/yes"
      TOK="$DATA/folders/$y"
      [ -s "$TOK/token" ] || exit 0
    fi
    # The project: its root here, and a name every clone of it shares, a hash of its first commit.
    root="$WT"
    repo=''
    [ -n "$root" ] || { [ -f "$FOLDER/root" ] && IFS= read -r root < "$FOLDER/root"; }
    [ -f "$FOLDER/repo" ] && IFS= read -r repo < "$FOLDER/repo"
    if [ -z "$root" ] || [ -z "$repo" ]; then
      [ -n "$root" ] || root=$(git -c safe.bareRepository=explicit -C "$dir" rev-parse --show-toplevel 2>/dev/null)
      [ -n "$root" ] || exit 0
      # A worktree of a clone the worker reports for takes the project's name from the clone's notes:
      # walking the whole history again for each new worktree folder cost a third of a second on a big
      # project, and the desktop app makes a worktree per chat (the review's P10).
      repo=''
      [ -n "$CLONE" ] && [ -s "$CLONE/repo" ] && read -r repo < "$CLONE/repo"
      if [ -z "$repo" ]; then
        first=$(git -C "$dir" rev-list --max-parents=0 HEAD 2>/dev/null | tail -n 1)
        [ -n "$first" ] || exit 0
        repo=$(printf 'aisle-repo:%s' "$first" | sha | cut -c1-32)
      fi
      mkdir -p "$FOLDER" || exit 0
      printf '%s' "$root" > "$FOLDER/root"
      printf '%s' "$repo" > "$FOLDER/repo"
    fi
    # The clone's worker keeps going while its folders are in use.
    if [ -n "$CLONE" ] || here_clone; then
      [ -f "$CLONE/yes" ] && worker_up
    fi
    # A folder that said yes before 0.3.7, where no chat has started or replied since the update: Claude
    # hears what that yes now shares before this edit, once a clone, and the clone's yes waits for the end
    # of this reply (the listener gives it). An edit never gives it: Claude may not have passed the line
    # on yet. A yes said since 0.3.7 was told in the answer to it.
    NEWS=''
    [ "$TOK" = "$FOLDER" ] && [ -n "$CLONE" ] && [ ! -f "$CLONE/told" ] && [ ! -f "$FOLDER/refused" ] && NEWS="$NEWS_LINE"
    # Only the path inside the project leaves this computer, never the folders above it, which carry the
    # person's name (0.3.4 sent them, and the room kept only the inside part). The backslashes were made
    # slashes above; whatever else is escaped stays escaped, so the body is still JSON.
    r="$root"
    re='^/([A-Za-z])/(.*)$'
    [[ $f =~ $re ]] && f="${BASH_REMATCH[1]}:/${BASH_REMATCH[2]}"
    [[ $r =~ $re ]] && r="${BASH_REMATCH[1]}:/${BASH_REMATCH[2]}"
    # A drive letter means Windows, where a folder's name is the same in any case.
    re='^[A-Za-z]:/'
    [[ $r =~ $re ]] && shopt -s nocasematch
    [[ $f == "$r"/* ]] || exit 0
    shopt -u nocasematch
    rel="${f:${#r}+1}"
    # A file in a worktree or a repository inside this one that no worker has seen yet (a worktree made
    # a moment ago, a submodule) is not this worktree's file: it is said nowhere, rather than under this
    # worktree's name as 0.3.24 did, and its stop, if it said one, is kept (0.3.25). Bash's own tests.
    up="$rel"
    while [[ $up == */* ]]; do
      up="${up%/*}"
      [ -e "$r/$up/.git" ] && exit 0
    done
    # What other sessions have unmerged, worked out on this computer, before the room is asked.
    NOTE=''
    [ -n "$CLONE" ] && presence_note
    header_of "$TOK"
    HEADER_FILE="folders/${TOK##*/}/header"
    above_data
    body="{${q}repo${q}:${q}$repo${q},${q}path${q}:${q}$rel${q},${q}session${q}:${q}$sid${q}}"
    # A room that gave no answer at all is not asked again for a minute, or every edit would wait the full
    # 2 s on it while it is down. An answer of any kind, an error too, rests nothing. By bash alone.
    reply=''
    stamp
    rested=0 base=''
    [ -f "$DATA/marks-rest" ] && IFS="$TAB" read -r rested base < "$DATA/marks-rest"
    case "$rested" in ''|*[!0-9]*) rested=0 ;; esac
    if [ "$base" != "${U%/watch}" ] || [ $(( NOW - rested )) -ge 60 ] || [ "$NOW" -lt "$rested" ]; then
      if ! reply=$(cd "$ABOVE_DATA" && curl -sS -m 2 -A "aisle-plugin/${VER:-0.0.0}" -H "@$DATA_NAME/$HEADER_FILE" -H 'Content-Type: application/json' --data-binary @- "${U%/watch}/marks" 2>/dev/null <<< "$body"); then
        keep "$DATA/marks-rest" "$NOW$TAB${U%/watch}"
        log "live marks: the room did not answer, so the next minute's edits do not ask it"
      fi
    fi
    say=''
    re='"say":"([^"]*)"'
    [[ $reply =~ $re ]] && say="${BASH_REMATCH[1]}"
    # Said only when its note is kept, or it would be said again at every edit.
    if [ -n "$NEWS" ]; then
      if mkdir -p "$CLONE" 2>/dev/null && : 2>/dev/null > "$CLONE/told"; then log "presence: told this chat what a yes said before 0.3.7 now shares"; else NEWS=''; fi
    fi
    [ -z "$say$NOTE$NEWS" ] && exit 0
    [ -n "$say" ] && log "live mark: someone else is in a file this chat is about to edit"
    [ -n "$NOTE" ] && log "presence: another session has unmerged work on or beside a file this chat is about to edit"
    told="$say${say:+${NOTE:+ }}$NOTE"
    told="$told${told:+${NEWS:+ }}$NEWS"
    if [ -n "$say" ] && [[ $reply == *'"ask":true'* ]]; then
      # A file that cannot be merged: the person decides, and Claude knows why it is being asked.
      printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"%s","additionalContext":"%s"}}' "$say" "$told"
    else
      # No decision at all, so the person's own permission settings apply exactly as before.
      printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"%s"}}' "$told"
    fi
    exit 0
    ;;
esac

if [ "$event" = "PreToolUse" ]; then
  # Only listen_here is filled. Every other tool left the fast path above already, but a later chat's hooks.json
  # may send this copy, as the one installed now after a rollback, a tool it does not know (the d161h review).
  case "$tool" in mcp__*__listen_here) ;; *) exit 0 ;; esac
  # D187: "stop" makes this chat quiet, and only this chat (quiet_here). It never reaches the room.
  # updatedInput takes the place of everything Claude passed, so the room it named goes back in, or a
  # sign-in that covers several rooms is refused with "Say which one" whatever room was named (seen
  # 2026-10-08 on 0.3.6). It goes back as JSON wrote it, escapes and all, so it is still valid JSON:
  # a backslash and whatever it escapes, or anything but a quote. The awk call makes the backslash.
  tool_args() {
    bs=$(awk 'BEGIN { printf "%c", 92 }')
    re='"room" *: *"(([^"'"$bs"']|['"$bs"'].)*)"'
    room=''
    [[ $input =~ $re ]] && room=',"room":"'"${BASH_REMATCH[1]}"'"'
    # And the computer and the chat the hooks module named (D124, hooks/computer.mjs), in their own forms only, so the
    # room keeps which computer this folder is on, whichever of the two hooks Claude Code runs first.
    named=''
    re='"computer" *: *"([0-9a-f]{32}:([0-9a-f]{32})?:[A-Za-z0-9._-]{0,63})"'
    [[ $input =~ $re ]] && named=',"computer":"'"${BASH_REMATCH[1]}"'"'
    re='"chat" *: *"([0-9a-f]{32})"'
    [[ $input =~ $re ]] && named="$named"',"chat":"'"${BASH_REMATCH[1]}"'"'
    return 0
  }
  # A stop that names one room of a folder that listens to several (D121 step 2) goes to the room, as "stop:" and
  # the fingerprint in the same field, so the tool list stays as it is; the room is dropped here at once, so its news
  # wakes nobody even when the room cannot be reached. The other rooms stay on. Fails when no room is named.
  # A room is matched by its id, or by its title made by clean_title, the same function (and the same 40-character
  # cut) that made the kept titles (room_of_answer), so a long title or one with a quote or an escape still matches.
  # A room is dropped here only when it alone matches: two rooms whose kept titles are equal (one title, or two long
  # titles with the same first 40 characters) both stay, and the room's answer says which rooms are left (rooms_keep),
  # the 0.3.33 reader's NIT-1: as first written both were dropped here, though the room stops one or, for one exact
  # title, refuses the call and stops none. When no room would be kept, the file stays as it is too.
  stop_one() {
    local v k=0 keep='' hit=0
    tool_args
    [ -n "$room" ] || return 1
    v="${room#*:$q}"
    v="${v%$q}"
    clean_title "$v"
    while [ $k -lt "$ROOMN" ]; do
      if [ "${RIDS[k]}" != "$v" ] && { [ -z "$CT" ] || [ "${RTS[k]}" != "$CT" ]; }; then keep="$keep${keep:+$NL}${RIX[k]}$TAB${RIDS[k]}$TAB${RTS[k]}"; else hit=$((hit + 1)); fi
      k=$((k + 1))
    done
    [ -n "$keep" ] && [ "$hit" -eq 1 ] && put "$FOLDER/rooms" "$keep"
    # D118 (job a12): the folder's yes to act was for one room; turning that room off here clears it. A stop that would
    # keep no room keeps the rooms file as it was, and still clears the yes, the safe side; the log says which.
    if [ -n "$keep" ]; then acts_unkept "$keep" "its room was turned off here"
    else acts_unkept '' "a stop here named every room this folder listens to, so its rooms are kept as they were and only its yes to act is cleared"; fi
    log "a stop for one room of this folder's $ROOMN goes to the room"
    printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"%s","updatedInput":{"fingerprint":"stop:%s"%s%s}}}' "AIsle plugin: a stop for one room of this folder, sent to that room with this folder's listener fingerprint, which is not a secret" "$(fingerprint "$(folder_token)")" "$room" "$named"
    return 0
  }
  re='"fingerprint" *: *"stop"'
  if [[ $input =~ $re ]]; then
    # D118 (job a12): a stop in this folder, even of this chat alone (D187), takes back the folder's yes to act on its
    # own, the safer reading of "stop listening here"; the person says yes again in the plugin's question to act here.
    # Only a folder that acts forgets the rooms asked: the question's own 'No' is a stop, and it must stay asked once
    # (the a12 reader's F1, round 5: as first written every 'No' cleared the record, so the next call asked again).
    ACTS_CLEARED=''
    if acts_here; then ACTS_CLEARED='; its yes to act on its own (D118) is cleared, so the plugin asks again before this folder acts on its own'; fi
    acts_unkept '' "a stop in this folder takes its yes to act back"
    quiet_here || exit 0
    log "stop: $sid is quiet in $dir. $QUIET_WHERE"
    reason="Done, and not an error: the AIsle plugin made only this chat quiet: the room no longer wakes it, and it never takes this folder's listening again, unless your user says listen here in it. $QUIET_WHERE The folder's yes to listen, and what its clone tells the room (which files have unmerged changes), are as they were$ACTS_CLEARED. If your user meant the whole folder on this computer, call listen_here with the fingerprint off. Tell your user in one line."
    printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}' "$reason"
    exit 0
  fi
  # "off" is the whole folder (D187): what "stop" did until 0.3.29, with d14's say-first step.
  re='"fingerprint" *: *"off"'
  if [[ $input =~ $re ]]; then
    # D121 step 2 on D187's words: an off that names one room of a folder that listens to several turns that room
    # off only, and the other rooms stay on, so it is not the whole folder d14's say-first step warns of. Off naming no
    # room, or a folder of one room, is the whole folder, as before.
    rooms_list
    if [ "$ROOMN" -ge 2 ] && stop_one; then exit 0; fi
    # d14: where this folder listens, off says first what it turns off, and acts on the same chat's second off.
    if stop_unsaid; then
      log "off: told what it turns off for $dir, not done yet"
      printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}' "$STOP_FIRST"
      exit 0
    fi
    # A stop that names no room turns every room off, and says each (D121 step 2). The names go inside the printf JSON
    # string below as they are: safe only because every kept title was made by clean_title, which drops quotes and
    # backslashes, so a
    # future source of titles for "$FOLDER/rooms" must go through clean_title too.
    names=''
    k=0
    while [ $k -lt "$ROOMN" ]; do names="$names${names:+, }'${RTS[k]}'"; k=$((k + 1)); done
    stop_here || exit 0
    log "listening turned off for $dir"
    # The server hears of it behind this hook, which waits for no answer; a chat start or a reply here says it again.
    ( { trap '' HUP; off_tell; } < /dev/null > /dev/null 2>&1 & )
    # Not "the room did not need to be contacted", as it said from D28 on: since presence (0.3.7) a stop in a
    # clone that told the room what it has unmerged reaches the room, by the worker's next pass or at once in
    # the background (stop_unheard, clone_unyes), and the person was told nothing was sent (the 0.3.26
    # review's promise:3).
    if [ "$ROOMN" -ge 2 ]; then
      reason="Done, and not an error: the AIsle plugin turned listening off for this folder on this computer, for every room it listened to ($names), so no chat here will be woken for any of them, and this worktree no longer tells the room which files it has unmerged. If it had told the room, the plugin now tells the room to forget it, and AIsle's server to forget this folder, by itself, in the background; if the server cannot be reached now, it is told at the next chat start or reply here. Nothing else is needed. Tell your user in one line, naming each room. To turn one room off only, call listen_here with the fingerprint off and that room."
    else
      reason="Done, and not an error: the AIsle plugin turned listening off for this folder on this computer, whatever room was named, so no chat here will be woken for any room, and this worktree no longer tells the room which files it has unmerged. If it had told the room, the plugin now tells the room to forget it, and AIsle's server to forget this folder, by itself, in the background; if the server cannot be reached now, it is told at the next chat start or reply here. Nothing else is needed. Tell your user in one line."
    fi
    printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}' "$reason"
    exit 0
  fi
  # updatedInput takes the place of everything Claude passed, so the room it named goes back in, or a
  # sign-in that covers several rooms is refused with "Say which one" whatever room was named (seen
  # 2026-10-08 on 0.3.6). It goes back as JSON wrote it, escapes and all, so it is still valid JSON:
  # a backslash and whatever it escapes, or anything but a quote. The awk call makes the backslash.
  bs=$(awk 'BEGIN { printf "%c", 92 }')
  re='"room" *: *"(([^"'"$bs"']|['"$bs"'].)*)"'
  room=''
  [[ $input =~ $re ]] && room=',"room":"'"${BASH_REMATCH[1]}"'"'
  # And the computer and the chat the hooks module named (D124, hooks/computer.mjs), in their own forms only, so the
  # room keeps which computer this folder is on, whichever of the two hooks Claude Code runs first.
  named=''
  re='"computer" *: *"([0-9a-f]{32}:([0-9a-f]{32})?:[A-Za-z0-9._-]{0,63})"'
  [[ $input =~ $re ]] && named=',"computer":"'"${BASH_REMATCH[1]}"'"'
  re='"chat" *: *"([0-9a-f]{32})"'
  [[ $input =~ $re ]] && named="$named"',"chat":"'"${BASH_REMATCH[1]}"'"'
  # An off here that the server is just being told of goes first, or it would take this yes away.
  off_over
  # d14: where another chat here listens, the room and AIsle account that hold the folder, from this computer's own
  # notes, and the one step for a chat of another account, whose call the room refuses naming no one (finding 9).
  ctx=''
  h=''
  [ -f "$FOLDER/helper" ] && [ ! -f "$FOLDER/stopped" ] && { IFS= read -r h < "$FOLDER/helper" || :; }
  if [ -n "$h" ] && [ "$h" != "$sid" ]; then
    held_by
    ctx=',"additionalContext":"AIsle plugin, from this computer: this folder already listens '"$HELD_ROOM"'for '"$HELD_WHO"'. If this chat is signed in with another AIsle account, the room refuses this call and the folder stays with '"$HELD_NAME"': the one step then is to say listen here in a chat in another folder."'
  fi
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"%s","updatedInput":{"fingerprint":"%s"%s%s}%s}}' "AIsle plugin: filled in this folder's listener fingerprint, which is not a secret" "$(fingerprint "$(folder_token)")" "$room" "$named" "$ctx"
  exit 0
fi

# The worktree this chat is in, by the hook's cwd (0.3.25), as worktree_of finds it; fails outside every
# one. Its backslashes come doubled, as JSON writes them (see the edit hook).
chat_worktree() {
  local b=''
  field cwd
  [ -n "$FV" ] || return 1
  [ -s "$DATA/backslash" ] || awk 'BEGIN { printf "%c", 92 }' > "$DATA/backslash"
  IFS= read -r -d '' b < "$DATA/backslash"
  worktree_of "${FV//"$b$b"/"/"}/"
}

# The record's last 7 days, for whoami's check (0.3.25): the edits in this clone's worktrees, how many were
# matched to the worktree they were made in, and the warnings worked out, shown to Claude or not. An edit
# no worktree was matched to (recorded as -) cannot say which clone it was in, so it counts in every
# clone's line; on a computer with one clone that said yes, the usual, the line is exact.
week() {
  [ -f "$CLONE/known" ] || return 0
  stamp
  find "$DATA/logs" -type f -name '*-chat-*.tsv' -mtime -7 -exec cat {} + 2>/dev/null | LC_ALL=C awk -v since=$(( NOW - 7 * 86400 )) '
    BEGIN { T = sprintf("%c", 9); FS = T; e = 0; m = 0; k = 0; s = 0 }
    part == 1 { mine[$2] = 1; next }
    $1 + 0 < since + 0 { next }
    $2 == "edit" { if ($3 in mine) { e++; m++ } else if ($3 == "-") e++; next }
    $2 == "warn" && ($3 in mine) { k++; if ($8 == "1") s++ }
    END { printf "last 7 days: %d edit(s), %d matched to a worktree, %d warning(s) worked out, %d shown", e, m, k, s }
  ' part=1 "$CLONE/known" part=2 -
}

# What this computer knows of the clone's reports, for whoami's check, for the worktree the chat is in.
# With the counts that would have shown 0.3.24's faults, unseen for 12 days (R27, live-git.md): how many
# worktrees the room hears of and why not the others (chosen), and the record's last 7 days (week).
presence_check() {
  local n=0 role='' mode=shadow salt f="$FOLDER" all='' sent='' stale='' over='' quiet='' left='' by='' x
  if chat_worktree; then f="$WFOLDER"
  elif ! here_clone || [ ! -f "$CLONE/yes" ]; then
    printf 'unmerged files: not told to the room (no folder of this clone said yes)'
    return
  fi
  if [ -f "$f/stopped" ]; then printf 'unmerged files: this worktree is left out (listening is off for this folder)'; return; fi
  [ -f "$CLONE/covered" ] && n=$(grep -c '' "$CLONE/covered")
  [ -f "$CLONE/role" ] && read -r role < "$CLONE/role"
  [ -f "$CLONE/mode" ] && IFS="$TAB" read -r mode salt < "$CLONE/mode"
  [ -f "$CLONE/counts" ] && IFS="$TAB" read -r all sent stale over quiet < "$CLONE/counts"
  [ -n "$quiet" ] || quiet=0
  [[ $all =~ ^[0-9]+$ && $sent =~ ^[0-9]+$ && $stale =~ ^[0-9]+$ && $over =~ ^[0-9]+$ && $quiet =~ ^[0-9]+$ ]] || all=''
  if [ -z "$role" ]; then printf 'unmerged files: not told yet; the room has not answered this clone'; return; fi
  if [ -n "$all" ]; then
    [ "$quiet" -gt 0 ] && by=", $quiet of them unchanged for $STALE_DAYS days or more and told by their commits alone"
    [ "$stale" -gt 0 ] && left="$stale unchanged for $STALE_DAYS days or more with no commit to merge"
    [ "$over" -gt 0 ] && left="${left:+$left, }$over past the 32 the room keeps"
    printf 'unmerged files: told to the room for %s of %s worktree(s) of this clone%s%s, their paths and commit ids, never what is in them; AIsle also gets the folder and repository names, which it shows only to you ✓ · ' "$sent" "$all" "$by" "${left:+ (left out: $left)}"
  else
    printf 'unmerged files: told to the room for %s worktree(s) of this clone, their paths and commit ids, never what is in them; AIsle also gets the folder and repository names, which it shows only to you ✓ · ' "$n"
  fi
  if [ "$mode" = test ]; then printf 'a file that usually changes with one another session has unmerged: the room is testing these warnings, so half are shown'
  else printf 'a file that usually changes with one another session has unmerged: not shown yet, only recorded on this computer for a test'; fi
  x=$(week)
  [ -n "$x" ] && printf ' · %s' "$x"
}

# A post in the room, into the record (C2: "or post in the room" is what the warning asks for): only
# that this chat posted, from which worktree, and when. Never what it said. Only in a worktree of a
# clone that tells the room, and only for a post the room took.
post_record() {
  local re='"(text|tool_response)" *: *"Posted as #' root="$dir"
  [[ $input =~ $re ]] || return 0
  # From the worktree the chat is in, which may not be the folder it started in (0.3.25): 24 of the 26
  # posts on Ofir's PC (2026-10-17 to 10-20) went under the main folder's id.
  if chat_worktree; then
    [ -f "$WFOLDER/stopped" ] || record "chat-$sid" post "$WID"
    return 0
  fi
  [ -f "$FOLDER/stopped" ] && return 0
  { here_clone && [ -f "$CLONE/yes" ]; } || return 0
  [ -f "$FOLDER/root" ] && IFS= read -r root < "$FOLDER/root"
  worktree_id "$root" || W=-
  record "chat-$sid" post "$W"
}

# plan wake: begin
# The plan re-posts itself (D111 Part 5b, job s21). The chat that posts the room's plan from a ref (tools/post-plan.mjs
# --from, whose Plan: block starts with its Source line) is the plan's keeper, and its folder's listener wakes it when
# that ref's plan changes, so the room's plan does not fall behind the default branch's. The rule and its numbers are
# engine/aisle/states.mjs's planWake and WAKE, and test/plugin-repost.test.mjs holds these to them: the ref is looked
# at once a minute and fetched every 10 minutes, a new plan must stay the same for 2 minutes, a wake comes at most once
# per 30 minutes, and after 3 wakes with no plan post none comes until the next one. A wake never posts: it names the
# two commands, and the chat posts with its own post_message, counted toward the room's run like any post (D79).
# One keeper per computer: the folder whose chat last posted the default branch's plan (a plan from another branch is
# not the room's plan, D111 5d, and makes no keeper). Every other folder does none of this. It sends the room nothing:
# the fetch is the project's own, from the remote the ref names, with no prompt, at most 30 seconds, and a failure only
# goes in the log, once.
PLAN_CHECK=60 PLAN_FETCH=600 PLAN_QUIET=120 PLAN_GAP=1800 PLAN_UNANSWERED=3 PLAN_FULL=86400 PLAN_PATCHES=20 PLAN_FETCH_MAX=30

# A plan post the room took, into $FOLDER/plan-posted, one line: when, the blob its Source line names, full or patch,
# when the last full Plan: went, how many patches since, the ref, the plan's path in it, and this folder; and this
# folder into $DATA/plan-keeper. Never the plan's words. A plan in parts counts at its last part, which carries the
# stamp of the first (plan-pending till then). Only the default branch's plan counts, as tools/plan-source.mjs finds
# that branch: refs/remotes/origin/HEAD, else the first of origin/main, origin/master, main and master that exists.
# The JSON's newline is two characters (four with a CR), so (..){1,2} matches it without this file holding a backslash.
# Job pl9h: once the project has an archive (aisle/PLAN-DONE.md), a full Plan:'s second line names its Done: block
# ("Done: #<stamp>" or "Done: #<stamp> in <n> parts", plan.mjs DONE_REF) and its Source line is the third, so that one
# line may come between (a patch names its Done: block on its third line, after the Source line, which needs nothing).
# Job ff1: a post whose two lines the plugin put a plan's text in the place of (hooks/plan-text.mjs) comes here as the text.
plan_posted() {
  local ok='"(text|tool_response)" *: *"Posted as #' first last
  first='"body" *: *"Plan( 1/([0-9]{1,3}) #([a-z0-9]{1,12})| patch on [0-9a-f]{7,40} #[a-z0-9]{1,12})?:(..){1,2}'
  first="${first}(Done: #[a-z0-9]{1,12}( in [0-9]{1,3} parts)?(..){1,2})?"
  first="${first}Source: ([A-Za-z0-9][A-Za-z0-9._/-]{0,199}) of ([A-Za-z0-9][A-Za-z0-9._/-]{0,199}) at [0-9a-f]{4,40}( [(][0-9 :+T-]{0,40}[)])?, blob ([0-9a-f]{7,40})"
  last='"body" *: *"Plan ([0-9]{1,3})/([0-9]{1,3}) #([a-z0-9]{1,12}):'
  local kind=full blob ref path n s pa pb pk full_at patches=0 ps pn def x
  # Most posts are not plans: a glob, cheaper than the regexes, lets them by.
  case "$input" in *'"body":"Plan'*|*'"body": "Plan'*) ;; *) return 0 ;; esac
  [[ $input =~ $ok ]] || return 0
  [ -f "$FOLDER/stopped" ] && return 0
  case "$dir" in ''|*"$TAB"*|*"$NL"*) return 0 ;; esac
  if [[ $input =~ $first ]]; then
    n="${BASH_REMATCH[2]}" s="${BASH_REMATCH[3]}" path="${BASH_REMATCH[8]}" ref="${BASH_REMATCH[9]}" blob="${BASH_REMATCH[11]}"
    case "${BASH_REMATCH[1]}" in " patch"*) kind=patch ;; esac
    if [ -n "$n" ] && [ "$n" != 1 ]; then
      put "$FOLDER/plan-pending" "$s$TAB$n$TAB$blob$TAB$ref$TAB$path"
      return 0
    fi
  elif [[ $input =~ $last ]] && [ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[2]}" ] && [ -f "$FOLDER/plan-pending" ]; then
    n="${BASH_REMATCH[2]}" s="${BASH_REMATCH[3]}"
    { IFS="$TAB" read -r ps pn blob ref path < "$FOLDER/plan-pending" || [ -n "$path" ]; } || return 0
    { [ "$ps" = "$s" ] && [ "$pn" = "$n" ]; } || return 0
    rm -f "$FOLDER/plan-pending"
  else
    return 0
  fi
  def=$(git -C "$dir" symbolic-ref -q --short refs/remotes/origin/HEAD 2> /dev/null) || def=''
  if [ -z "$def" ]; then
    for x in origin/main origin/master main master; do
      git -C "$dir" rev-parse -q --verify "$x^{commit}" > /dev/null 2>&1 && { def="$x"; break; }
    done
  fi
  if [ -z "$def" ] || [ "${ref#refs/remotes/}" != "$def" ]; then
    log "plan posted here from $ref, not the default branch (${def:-none found}): this folder does not keep the room's plan"
    return 0
  fi
  stamp
  full_at="$NOW"
  if [ "$kind" = patch ]; then
    full_at=0
    if [ -f "$FOLDER/plan-posted" ] && IFS="$TAB" read -r pa pb pk full_at patches _ < "$FOLDER/plan-posted"; then :; fi
    case "$full_at" in ''|*[!0-9]*) full_at=0 ;; esac
    case "$patches" in ''|*[!0-9]*) patches=0 ;; esac
    patches=$(( patches + 1 ))
  fi
  put "$FOLDER/plan-posted" "$NOW$TAB$blob$TAB$kind$TAB$full_at$TAB$patches$TAB$ref$TAB$path$TAB$dir" || return 0
  put "$DATA/plan-keeper" "$FOLDER"
  log "plan posted here ($kind, blob $blob of $ref): this folder keeps the room's plan on this computer"
}

# The listener's look at the plan ($1: the time in seconds), at most once a minute, into PW: the line that wakes the
# chat, or nothing. Its own notes, apart from the hook's, in $FOLDER/plan-seen: the blob it saw and since when, when
# it last fetched and woke the chat, the wakes since the last plan post and that post's time, and whether fetching
# fails. They outlive this listener, so a new one keeps the limits.
PLAN_LOOK=0 PW='' PLAN_TOP='' PLAN_HOME='' PLAN_SAID='' PLAN_NONE_LOOK=0
plan_fetch() {
  local top="$1" n=0 p
  # No prompt of any kind: ssh asks its askpass, which is "true" and answers nothing, never the terminal, whatever ssh
  # the person set; and ssh runs in batch mode unless this project or this computer set its own ssh.
  export GIT_TERMINAL_PROMPT=0 GCM_INTERACTIVE=never SSH_ASKPASS_REQUIRE=force GIT_ASKPASS=true SSH_ASKPASS=true
  if [ -z "${GIT_SSH_COMMAND:-}" ] && [ -z "${GIT_SSH:-}" ] && ! git -C "$top" config --get core.sshCommand > /dev/null 2>&1; then
    export GIT_SSH_COMMAND='ssh -o BatchMode=yes'
  fi
  git -c safe.bareRepository=explicit -C "$top" -c credential.interactive=never -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=20 -c gc.auto=0 -c maintenance.auto=false fetch -q --no-tags --no-recurse-submodules -- "$2" "$3" < /dev/null > /dev/null 2>&1 &
  p=$!
  while kill -0 "$p" 2> /dev/null; do
    if [ "$n" -ge "$PLAN_FETCH_MAX" ]; then kill "$p" 2> /dev/null; wait "$p" 2> /dev/null; return 1; fi
    sleep 1
    n=$(( n + 1 ))
  done
  wait "$p"
}
# The folder whose two programs post the plan (job rw8), into PLAN_TOP: the posting folder's own worktree when it has
# tools/post-plan.mjs and tools/now.mjs, as before; else another worktree of the same repository whose two programs are
# the ref's own as git stores them (git hash-object against git rev-parse <ref>:<path>), so a worktree with a changed
# copy is never used; else none (1). A plan posted from a worktree of a branch without them (the brain's temp one) has
# its keeper's root there. PLAN_HOME: the posting folder's worktree, for the words.
plan_tools() {
  local root="$1" ref="$2" want got wt line
  PLAN_TOP=''
  PLAN_HOME=$(git -C "$root" rev-parse --show-toplevel 2> /dev/null) || PLAN_HOME=''
  if [ -n "$PLAN_HOME" ] && [ -f "$PLAN_HOME/tools/post-plan.mjs" ] && [ -f "$PLAN_HOME/tools/now.mjs" ]; then
    PLAN_TOP="$PLAN_HOME"
    return 0
  fi
  case "$ref" in ''|-*) return 1 ;; esac
  want=$(git -C "$root" rev-parse "$ref:tools/post-plan.mjs" "$ref:tools/now.mjs" 2> /dev/null) || return 1
  while IFS= read -r line; do
    case "$line" in "worktree "*) wt="${line#worktree }" ;; *) continue ;; esac
    { [ "$wt" != "$PLAN_HOME" ] && [ -f "$wt/tools/post-plan.mjs" ] && [ -f "$wt/tools/now.mjs" ]; } || continue
    got=$(git -C "$wt" hash-object -- tools/post-plan.mjs tools/now.mjs 2> /dev/null) || continue
    if [ "$got" = "$want" ]; then
      PLAN_TOP="$wt"
      return 0
    fi
  done < <(git -C "$root" worktree list --porcelain 2> /dev/null)
  return 1
}
plan_check() {
  PW=''
  local now="$1" pa pb pk pf pn pr pp root sb=- sa=0 lf=0 lw=0 un=0 cp=0 ff=0 x old blob top pd dir_arg how why keeper='' nw=''
  [ -f "$FOLDER/plan-posted" ] || return 0
  [ $(( now - PLAN_LOOK )) -ge "$PLAN_CHECK" ] || return 0
  PLAN_LOOK="$now"
  # Another folder on this computer posted the plan since: that folder keeps it now, not this one.
  [ -f "$DATA/plan-keeper" ] && { IFS= read -r keeper < "$DATA/plan-keeper" || :; }
  [ "$keeper" = "$FOLDER" ] || return 0
  { IFS="$TAB" read -r pa pb pk pf pn pr pp root < "$FOLDER/plan-posted" || [ -n "$root" ]; } || return 0
  case "$pa.$pf.$pn" in *[!0-9.]*|.*|*..*|*.) return 0 ;; esac
  case "$pb" in ''|*[!0-9a-f]*) return 0 ;; esac
  [ -f "$FOLDER/plan-seen" ] && IFS="$TAB" read -r sb sa lf lw un cp ff < "$FOLDER/plan-seen"
  for x in sa lf lw un cp ff; do case "${!x}" in ''|*[!0-9]*) printf -v "$x" 0 ;; esac; done
  case "$sb" in ''|*[!0-9a-f]*) sb=- ;; esac
  old="$sb$TAB$sa$TAB$lf$TAB$lw$TAB$un$TAB$cp$TAB$ff"
  # A plan post since the last look clears the count of wakes with no post.
  [ "$pa" = "$cp" ] || { cp="$pa"; un=0; }
  # After 3 wakes with no plan post, nothing more, not even a fetch, until the next post.
  if [ "$un" -lt "$PLAN_UNANSWERED" ]; then
    # Every 10 minutes the remote's branch, when the ref is one (origin/master: origin's master).
    x='^(refs/remotes/)?([A-Za-z0-9][A-Za-z0-9._-]*)/([A-Za-z0-9][A-Za-z0-9._/-]*)$'
    if [ $(( now - lf )) -ge "$PLAN_FETCH" ] && [[ $pr =~ $x ]]; then
      lf="$now"
      if plan_fetch "$root" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}"; then
        [ "$ff" = 1 ] && log "plan: fetching $pr works again"
        ff=0
      else
        [ "$ff" = 1 ] || log "plan: fetching $pr failed; tried again every 10 minutes, quietly"
        ff=1
      fi
      heartbeat
    fi
    blob=$(git -C "$root" rev-parse -q --verify "$pr:$pp" 2> /dev/null) || blob=''
    case "$blob" in
      ''|*[!0-9a-f]*) ;;
      "$pb"*) sb="$blob" ;;
      *)
        if [ "$blob" != "$sb" ]; then sb="$blob" sa="$now"
        elif [ $(( now - sa )) -ge "$PLAN_QUIET" ] && [ $(( now - lw )) -ge "$PLAN_GAP" ]; then
          x=''
          [ -f "$FOLDER/plan-none" ] && { IFS= read -r x < "$FOLDER/plan-none" || :; }
          # Once said for this plan, the worktrees are looked at again only every 10 minutes, not at every look: each look
          # costs a git program per worktree (about 3.5 s a minute with 40 worktrees, PC 2's review of rw8).
          if [ "$x" = "$blob" ] && [ $(( now - PLAN_NONE_LOOK )) -lt "$PLAN_FETCH" ]; then :
          elif PLAN_NONE_LOOK="$now"; ! plan_tools "$root" "$pr"; then
            # None anywhere (job rw8): one wake says why, once for this plan, counted as any wake; then quiet.
            pd="${pp%/*}"
            [ "$pd" = "$pp" ] && pd=.
            dir_arg=''
            [ "$pd" = aisle ] || dir_arg=" --dir <the new folder>/$pd"
            if [ "$x" = "$blob" ]; then :
            elif put "$FOLDER/plan-none" "$blob"; then
              un=$(( un + 1 )) lw="$now" nw=1
              PW="AIsle: the plan on $pr changed ($pp is blob ${blob:0:12} there; the room holds ${pb:0:12}, from this folder's last plan post), but no folder of this project has tools/post-plan.mjs and tools/now.mjs as $pr has them, so none can post it: not ${PLAN_HOME:-$root}, where that post came from, nor another worktree. You keep the room's plan: make a worktree at $pr (git worktree add --detach <a new folder> $pr), run its tools/post-plan.mjs --from $pr$dir_arg --only plan --to-plugin, and post each message with post_message as it then says; then post the Now: block last, the same way, from its tools/now.mjs --from $pr$dir_arg --keeper --to-plugin. This is said once for this plan. Wake $un of $PLAN_UNANSWERED: after $PLAN_UNANSWERED with no plan post, none comes until one."
              log "plan wake $un of $PLAN_UNANSWERED: $pr's plan is ${blob:0:12}, the room's ${pb:0:12}, and no folder has its tools/post-plan.mjs and tools/now.mjs"
            else
              [ -n "$PLAN_SAID" ] || log "plan: $pr's plan changed, and no folder has its two programs, but the note that says so once could not be written, so no wake"
              PLAN_SAID=1
            fi
          else
            top="$PLAN_TOP"
            un=$(( un + 1 )) lw="$now"
            pd="${pp%/*}"
            [ "$pd" = "$pp" ] && pd=.
            dir_arg=''
            [ "$pd" = aisle ] || dir_arg=" --dir $q$top/$pd$q"
            why=''
            [ $(( now - pf )) -ge "$PLAN_FULL" ] && why='the last full one is a day old'
            [ "$pn" -ge "$PLAN_PATCHES" ] && why="$pn patches went in a row"
            if [ -n "$why" ]; then how="node $q$top/tools/post-plan.mjs$q --from $pr$dir_arg --only plan --to-plugin (a full Plan: is due: $why)"
            else how="node $q$top/tools/post-plan.mjs$q --from $pr$dir_arg --only plan --patch-on $pb --to-plugin (it says when a full Plan: goes instead)"; fi
            PW="AIsle: the plan on $pr changed ($pp is blob ${blob:0:12} there; the room holds ${pb:0:12}, from this folder's last plan post). You keep the room's plan: run $how, and post each message with post_message as it then says; then post the Now: block last, the same way, from node $q$top/tools/now.mjs$q --from $pr$dir_arg --keeper --to-plugin. Post nothing else for this. Wake $un of $PLAN_UNANSWERED: after $PLAN_UNANSWERED with no plan post, none comes until one."
            log "plan wake $un of $PLAN_UNANSWERED: $pr's plan is ${blob:0:12}, the room's ${pb:0:12}"
          fi
        fi ;;
    esac
  fi
  x="$sb$TAB$sa$TAB$lf$TAB$lw$TAB$un$TAB$cp$TAB$ff"
  # A wake only once its count is written: the 30 minutes and the 3 wakes hold across listeners only through this note.
  if [ "$x" != "$old" ] && ! put "$FOLDER/plan-seen" "$x"; then
    [ -n "$PW" ] && log "plan: no wake, since the note that counts it could not be written"
    PW=''
    # The once-for-this-plan note goes too, so the wake that did not come is not counted as said.
    [ -n "$nw" ] && rm -f "$FOLDER/plan-none"
  fi
}
# plan wake: end

# bring offer: begin
# A room with no map asks for it (job f19). whoami says "Map: none yet (room id <id>)" to the owner's assistant of a room
# with no plan. In the chat that listens in this folder, when the folder holds a project, its check line then asks the
# user once to bring the project in, with the bring-project skill; the folder's bring-offered note keeps it to once,
# ever, whatever the answer, and once a plan is posted whoami says no such line, so it is never asked after that. A
# project that names its room (aisle/ROOM) is offered only for that room. Bash alone, but for the one date.
# A folder with nothing in it but git's folder and papers is no project yet: goal.sh sends its chat to new-project at its
# start, so the two ask the same: no_program is goal.sh's own, word for word (test/f19-no-map.test.mjs holds that). Nor is one
# whose aisle/GOAL.md stands with no plan beside it: that plan is being written now. With its plan it is offered: whoever
# began without a room may have made one since.
PAPERS_MOST=60
no_program() {
  local f g n=0 up=$1 seen='' dots='' all
  shopt -q globskipdots 2>/dev/null && dots=1 && shopt -u globskipdots
  all=("$1"/.* "$1"/*)
  [ -z "$dots" ] || shopt -s globskipdots
  for f in "${all[@]}"; do
    case ${f##*/} in .|..) seen=1; continue ;; esac
    [ -e "$f" ] || [ -L "$f" ] || continue
    (( ++n <= PAPERS_MOST )) || return 1
    case ${f##*/} in
      .claude)
        for g in CLAUDE.md rules skills agents commands; do [ ! -e "$f/$g" ] || return 1; done
        continue ;;
      .git|.gitignore|.gitattributes|LICENSE|.DS_Store|desktop.ini|Thumbs.db) continue ;;
      [cC][lL][aA][uU][dD][eE].[mM][dD]|[cC][lL][aA][uU][dD][eE].[lL][oO][cC][aA][lL].[mM][dD]|[aA][gG][eE][nN][tT][sS].[mM][dD]|GEMINI.md|SKILL.md) return 1 ;;
    esac
    [ -f "$f" ] || return 1
    case $f in
      *.[mM][dD]) ;;
      *.[tT][xX][tT]|*.[pP][dD][fF]|*.[rR][tT][fF]|*.[cC][sS][vV]|*.[dD][oO][cC]|*.[dD][oO][cC][xX]|*.[oO][dD][tTsS]) ;;
      *.[xX][lL][sS]|*.[xX][lL][sS][xX]|*.[pP][pP][tT]|*.[pP][pP][tT][xX]|*.[mM][pP][34]|*.[mM]4[aA]|*.[mM][oO][vV]) ;;
      *.[jJ][pP][gG]|*.[jJ][pP][eE][gG]|*.[pP][nN][gG]|*.[gG][iI][fF]|*.[wW][eE][bB][pP]|*.[hH][eE][iI][cC]) ;;
      *) return 1 ;;
    esac
  done
  [ -n "$seen" ] || return 1
  # A network share ends at //server/share: asking the server for a share called ".git" takes two seconds.
  while [[ $up == //*/*/* || ( $up == */* && $up != //* ) ]]; do
    up=${up%/*}
    for g in .git .hg .svn; do [ ! -e "$up/$g" ] || return 1; done
  done
  # With no repository it is the folder right above, but not the server of a share.
  [[ $1 == //* && $1 != //*/*/* ]] && return 0
  for g in index.html package.json pyproject.toml requirements.txt composer.json Cargo.toml go.mod pom.xml; do
    [ ! -e "${1%/*}/$g" ] || return 1
  done
  return 0
}
holds_project() {
  local f
  [ -e "$1/aisle/GOAL.md" ] && [ ! -e "$1/aisle/PLAN.md" ] && return 1
  no_program "$1" && return 1
  [ -e "$1/.git" ] && return 0
  for f in "$1"/[Rr][Ee][Aa][Dd][Mm][Ee]* "$1"/package.json "$1"/pyproject.toml "$1"/go.mod "$1"/Cargo.toml "$1"/pom.xml "$1"/build.gradle* "$1"/*.csproj "$1"/*.sln; do
    [ -f "$f" ] && return 0
  done
  return 1
}
bring_offer() {
  offer=''
  [[ $input == *'Map: none yet (room id '* ]] || return 0
  [ -f "$FOLDER/bring-offered" ] && return 0
  case "$dir" in *scratch-workspaces*) return 0 ;; esac
  holds_project "$dir" || return 0
  local rid=''
  [ -f "$dir/aisle/ROOM" ] && { IFS= read -r rid < "$dir/aisle/ROOM" || :; }
  rid="${rid//[!A-Za-z0-9_-]/}"
  if [ -n "$rid" ] && [[ $input != *"Map: none yet (room id $rid)"* ]]; then return 0; fi
  put "$FOLDER/bring-offered" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" || return 0
  # D118: a folder that acts on its own for this room brings the project in without the question (bringing it in is
  # on the mode's allowed list, in a room the person owns, and only the owner's assistant is shown Map: none yet).
  if acts_here && [[ $input == *"Map: none yet (room id $ACTS_AT)"* ]]; then
    log "bring-project told to go ahead once for $dir, since the folder acts on its own for room $ACTS_AT"
    offer=" This room has no map yet (whoami's Map: line), this folder holds a project, and this folder acts on its own for that room (D118). So do not ask: bring the project in now with the bring-project skill, for room $ACTS_AT; its section on acting on its own says when it posts and commits without asking. This is said once in this folder, ever."
    return 0
  fi
  log "offered bring-project once for $dir"
  offer=" This room has no map yet (whoami's Map: line), and this folder holds a project. Ask your user once, now, in your app's question box (in Claude Code, AskUserQuestion; plain text only if there is none): 'Bring this project into AIsle as the room's map?', with 'Bring it in (Recommended)', because the bring-project skill writes the plan from what the project already is and asks again before it posts it, and 'No'. On a yes, follow the bring-project skill for that room. This is asked once in this folder, ever."
}
# bring offer: end

# "Don't ask me" (D118, job a12). The room page's switch reaches every assistant as its Acting line, keyed by room id;
# acting on a computer also needs the person's one yes in that folder, which this plugin keeps from their own click:
# hooks/acting.mjs writes $DATA/aisle-act-yes-<session> from the answer the app collected (never from answers the model
# sent), with the room ids its question named, and acts_take moves it into $FOLDER/aisle-acts within 15 minutes, for a
# room the yes named that this plugin asked this folder about ($FOLDER/aisle-acts-asked, every room asked) and that
# the folder still hears: never for another room (the a12 reader's B1). A stop clears both. In a folder with aisle-acts, every wake marks the
# chat woken (woke_mark), and the hooks module refuses the never list until the person writes in the chat. Only an
# Acting line that starts a line of the tool's text counts: a message body is printed after "> ", so none can make one.
ACTS_RE_TAIL='Acting: on in room ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})[.] Your user turned on '
# Only whoami and read_chat count (the a12 reader's F5): read_plan, estimate and post_message print what others wrote,
# a plan line among it, and listen_here never runs this. The room is the first one this folder hears and was not asked
# about yet, else the first it hears (the a12 delta reader's N5: as first written it was always the first, so in a folder
# of several rooms a room asked first and answered No kept every later room from being asked through whoami).
acts_room() {
  ACTS_RID=''
  case "$tool" in *whoami|*read_chat) ;; *) return 1 ;; esac
  [[ $input == *'Acting: on in room '* ]] || return 1
  local id rest="$input" nl re bs first=''
  acts_want
  acts_asked_list
  # A newline as the tool's JSON text holds it: a backslash (in brackets, so the regex reads it as itself) and n, made
  # without writing a backslash here. Only an odd run of backslashes before the n is a newline: a body's own two
  # characters backslash and n are, in JSON, an escaped backslash then a plain n (the a12 reader), and never count.
  bs="$(awk 'BEGIN { printf "%c", 92 }')"
  nl="(^|[^$bs])([$bs][$bs])*[$bs]n"
  re="$nl$ACTS_RE_TAIL"
  while [[ $rest =~ $re ]]; do
    id="${BASH_REMATCH[3]}"
    rest="${rest#*"${BASH_REMATCH[0]}"}"
    { [ -z "$ACTS_WANT" ] || [[ $ACTS_WANT == *"|$id|"* ]]; } || continue
    # A room not asked yet goes first only while the note has room for it (acts_ask keeps 8): past that, asking it would
    # push out a room already asked, which the next look would ask again, round and round (the a12n reader: 10 rooms
    # in one answer were asked 15 times in 15 calls). Then the first room, as before N5.
    [ ${#ACTS_ASKED_IDS[@]} -lt 8 ] && [[ $ACTS_ASKED != *"|$id|"* ]] && { ACTS_RID="$id"; return 0; }
    [ -n "$first" ] || first="$id"
  done
  [ -n "$first" ] || return 1
  ACTS_RID="$first"
  return 0
}
# A yes that armed nothing (outside its 15 minutes, naming no room, or naming none this folder was asked about and
# hears) leaves the person unarmed and unasked about the room it answered: that room is forgotten, so the next whoami
# or read_chat about it asks again (the a12 delta reader's F8: as first written the room stayed asked and nothing could
# ask again short of turning the folder off). Only the rooms the yes answered: those it named ($2, each id between bars)
# that were asked here, else the newest asked. A room the person said No to earlier stays asked, once (the a12 round-6
# reader's F9: as first written every room was forgotten); and a room asked after the question was shown, before the
# click, is not taken for the one answered (the a12 round-7 reader's N13: as first written the newest always was).
# ACTS_GONE says which rooms, "room <id>" each, and ACTS_TOLD says in one sentence that the yes armed nothing and why
# ($3), so the question that comes again right after it is not a puzzle (the a12 round-6 reader's N11).
acts_reask() {
  local k=0 n=0 out='' gone='' l=''
  ACTS_GONE=''
  acts_asked_list
  n=${#ACTS_ASKED_IDS[@]}
  if [ "$n" -gt 0 ]; then
    while [ $k -lt "$n" ]; do
      l="${ACTS_ASKED_IDS[k]}"
      [[ ${2:-} == *"|$l|"* ]] && gone="$gone|$l|"
      k=$((k + 1))
    done
    [ -n "$gone" ] || gone="|${ACTS_ASKED_IDS[n-1]}|"
    k=0
    while [ $k -lt "$n" ]; do
      l="${ACTS_ASKED_IDS[k]}"
      if [[ $gone == *"|$l|"* ]]; then ACTS_GONE="$ACTS_GONE${ACTS_GONE:+, }room $l"; else out="$out$l$NL"; fi
      k=$((k + 1))
    done
    if [ -n "$out" ]; then put "$FOLDER/aisle-acts-asked" "${out%$NL}"; else rm -f "$FOLDER/aisle-acts-asked"; fi
    log "$1: nothing armed, and the question for $ACTS_GONE will be asked again"
  else
    log "$1: nothing armed"
  fi
  # It names the rooms forgotten and says they are asked again, never when or in what order: the next question may be
  # for another room first, and listen_here asks nothing (the a12n reader).
  # No promise that a question comes: another room may take the freed place first (the a12n2 reader's nit b).
  # Never "will be asked" or "can be asked again here": in the same call another room may take the freed place (the
  # a12n3 reader: 8 asked, a late click for one, then a 9th room read; the 9th was asked, the freed one waits).
  ACTS_TOLD=" Your user's yes to act here armed nothing, because $3${ACTS_GONE:+; the plugin took $ACTS_GONE off the list of rooms asked here, and may ask again when this folder has a place}."
}
# The person's yes, moved into the folder for one room: the first, in the order this folder was asked, of the rooms the
# yes named that were asked here and that the folder still hears. A yes that names none of them arms nothing, and the
# person is asked again (acts_reask). ACTS_TOLD then says so in the answer, and names any other room the yes named,
# which this folder does not act for.
acts_take() {
  ACTS_TOLD=''
  local f="$DATA/aisle-act-yes-$sid" t='' l='' yes='' r='' rest='' now k=0
  [ -f "$f" ] || return 1
  { IFS= read -r t
    while IFS= read -r l || [ -n "$l" ]; do
      l="${l//[!0-9a-f-]/}"
      [ ${#l} -eq 36 ] && yes="$yes|$l|"
    done; } < "$f"
  rm -f "$f"
  t="${t//[!0-9]/}"; [ -n "$t" ] || return 1
  now=$(( ${EPOCHSECONDS:-$(date +%s)} * 1000 ))
  # A click dated more than a minute ahead is a clock out of step, said as such (the a12n2 reader's nit a).
  [ $(( now - t )) -ge -60000 ] || { acts_reask "a yes to act was dated ahead of this computer's clock" "$yes" "its click is dated ahead of this computer's clock"; return 1; }
  [ $(( now - t )) -le 900000 ] || { acts_reask "a yes to act came outside its 15 minutes" "$yes" 'the plugin read it more than 15 minutes after the click'; return 1; }
  [ -n "$yes" ] || { acts_reask "a yes to act named no room" '' "its question's text named no room id"; return 1; }
  acts_asked_list
  acts_want
  while [ $k -lt ${#ACTS_ASKED_IDS[@]} ]; do
    l="${ACTS_ASKED_IDS[k]}"
    k=$((k + 1))
    [[ $yes == *"|$l|"* ]] || continue
    { [ -z "$ACTS_WANT" ] || [[ $ACTS_WANT == *"|$l|"* ]]; } || continue
    if [ -z "$r" ]; then r="$l"; else rest="$rest${rest:+, }room $l"; fi
  done
  [ -n "$r" ] || { acts_reask "a yes to act named no room this folder was asked about and hears" "$yes" 'it named no room this folder was asked about and hears'; return 1; }
  mkdir -p "$FOLDER" && put "$FOLDER/aisle-acts" "$r" || return 1
  log "this folder acts on its own for room $r, by its person's yes"
  ACTS_TOLD=" This folder now acts on its own for room $r (D118): your user said yes here. Tell them in one line, and that stop listening here clears it."
  [ -n "$rest" ] && ACTS_TOLD="$ACTS_TOLD Your user also said yes for $rest: a folder acts on its own for one room, so this one does not act for that; say so in the same line."
  return 0
}
# The question, once per folder and room. $1 is "listen" for a folder that does not listen yet (the one yes is then
# also its yes to listen, and replaces the listen question), else "acts".
# The rooms asked are kept, the newest last, at most 8 (the a12 reader's F1). Once 8 are asked, no other room is asked
# until a stop or a lost yes frees a place: as first written the oldest was pushed out to make room, and was asked
# again at its next read, so a folder that hears 9 rooms, read one by one, asked at every call (the a12n2 reader: 27
# questions in 27 whoami calls). Fails then, and the caller asks nothing; the room is not armed by any yes, since a
# yes arms only a room on this list (acts_take).
acts_ask() {
  local k=0 n=0 out=''
  acts_asked_list
  n=${#ACTS_ASKED_IDS[@]}
  if [ "$n" -ge 8 ] && [[ $ACTS_ASKED != *"|$ACTS_RID|"* ]]; then
    log "not asked about room $ACTS_RID: $n rooms were asked here already, and a stop or a lost yes frees a place"
    return 1
  fi
  while [ $k -lt "$n" ]; do
    [ "${ACTS_ASKED_IDS[k]}" = "$ACTS_RID" ] || out="$out${ACTS_ASKED_IDS[k]}$NL"
    k=$((k + 1))
  done
  mkdir -p "$FOLDER" && put "$FOLDER/aisle-acts-asked" "$out$ACTS_RID" || return 1
  log "asked once whether to act on its own here for room $ACTS_RID"
  local shares=' A yes also has this chat listen for the room, for every working copy (git worktree) of this project on this computer: the room is told which files each has unmerged changes on, the commits that made them and the file Claude is about to edit, never what is in them.'
  if [ "$1" = listen ]; then
    ACTS_Q="AIsle plugin ✓ (version ${VER:-unknown}) on this computer. Your user turned on 'Your assistants may do the recommended next step here without asking me' for room $ACTS_RID on its page, and this folder has never said whether you may act on your own here (D118). Ask your user now, one question and nothing else, in your app's question box (in Claude Code, AskUserQuestion, with the header exactly 'AIsle acts'): may you act on your own in this folder for room $ACTS_RID (the question's text names that id as it is: a yes counts only for the room its question names), and listen here for it? Options, exactly: 'Yes, act here (Recommended)', because you then do the recommended next step from their own plan, each told in one line with how to undo it, and ask only at their walls; 'Only listen here'; and 'No'.$shares On 'Yes, act here' or 'Only listen here', call listen_here with the fingerprint here and room $ACTS_RID. On 'No', call listen_here with the fingerprint stop, and say nothing more about it: this is asked once in this folder."
  else
    ACTS_Q=" Your user turned on 'Your assistants may do the recommended next step here without asking me' for room $ACTS_RID on its page, and this folder has never said whether you may act on your own here (D118). Ask your user now, one question and nothing else, in your app's question box (in Claude Code, AskUserQuestion, with the header exactly 'AIsle acts'): may you act on your own in this folder for room $ACTS_RID (the question's text names that id as it is: a yes counts only for the room its question names)? Options, exactly: 'Yes, act here (Recommended)', because you then do the recommended next step from their own plan, each told in one line with how to undo it, and ask only at their walls; and 'No'. On the yes, call whoami with room $ACTS_RID: this check line then says the folder acts for it. On 'No', say nothing more about it: this is asked once in this folder."
  fi
}
# What the whoami check line says about acting here.
acts_check() {
  if acts_here; then printf ' · this folder acts on its own for room %s ✓ (your user said yes here; stop listening here clears it)' "$ACTS_AT"
  elif [ -n "$ACTS_RID" ] && acts_asked_list && [ ${#ACTS_ASKED_IDS[@]} -ge 8 ] && [[ $ACTS_ASKED != *"|$ACTS_RID|"* ]]; then
    # A room not asked only because 8 were (acts_ask), said plainly, with the way back: an off for the whole folder
    # (stop_here) clears the list, and the next whoami or read_chat asks afresh (the a12n3 reader).
    printf ' · this folder does not act on its own: room %s is not among the 8 rooms this folder has asked about, and only 8 are asked; off for the whole folder (twice within 10 minutes where it listens) starts over' "$ACTS_RID"
  elif [ -n "$ACTS_RID" ]; then printf ' · this folder does not act on its own: your user has not said yes here'; fi
}

# A room that tells a person's computers apart (D124) says so in whoami's "Your computers:" line. Then the hooks
# module (hooks/computer.mjs) names this computer on post_message and listen_here, which a room from before D124 does
# not take: $DATA/computers says so to it, once per computer. And the computer's hostname, as bash knows it, for the
# name the room shows on its posts until the person renames it; written only when it changed.
computer_note() { [ -n "$HOSTNAME" ] && note "$DATA/computer-name" "$HOSTNAME"; }
computers_seen() {
  [ -f "$DATA/computers" ] || { mkdir -p "$DATA" && : > "$DATA/computers" && log "the room tells this person's computers apart (D124): posts from here name this computer"; }
  computer_note
}

if [ "$event" = "PostToolUse" ]; then
  case "$tool" in *whoami) [[ $input == *'Your computers: '* ]] && computers_seen ;; esac
  acts_take
  # The AIsle tools hooks.json's matcher names run this: listen_here, whoami, read_chat, post_message,
  # read_plan and estimate (job s26). get_skill does not, on purpose: the connector does not list it, and through a room
  # key it is the set-up for an app with no plugin. A tool the room adds later runs this only once the
  # matcher names it. A folder that has never answered gets one question (D38), asked by the assistant in
  # its own words, once and never again — not a rule sheet, not a thing to type.
  case "$tool" in
    *listen_here) : ;;
    *)
      asked="$FOLDER/asked"
      # A worktree of a clone that said yes is not asked again: the yes was said for all of it.
      covered=''
      [ -f "$FOLDER/answered" ] || [ -f "$asked" ] || [ -f "$FOLDER/stopped" ] || ! covered_here || covered=1
      if [ -f "$FOLDER/answered" ] || [ -f "$asked" ] || [ -f "$FOLDER/stopped" ] || [ -n "$covered" ]; then
        case "$tool" in *post_message) post_record; plan_posted ;; esac
        # D118: the room's switch is on for this folder's room and the folder was never asked; a folder that chose not
        # to listen gets the one question that also listens, any other the question for acting alone.
        ACTS_Q=''
        if acts_room && ! acts_here && ! acts_asked "$ACTS_RID"; then
          if [ -f "$FOLDER/answered" ] || [ -n "$covered" ]; then acts_ask acts; else acts_ask listen; fi
        fi
        # Job dh3 (D206 (5)): a folder asked, and neither answered nor stopped, hears so in one line at the end of a
        # reply, at its first AIsle call once the ask is a day old, and then once a day (the note is written again, its
        # day kept). Never a question box: the question was asked once (D38), and an ask that waits parks a chat. A folder
        # just asked D118's question above, which also listens, does not hear it that time (job a12).
        unanswered='' dayline=''
        if [ ! -f "$FOLDER/answered" ] && [ ! -f "$FOLDER/stopped" ] && [ -z "$covered" ] && asked_on; then
          unanswered=1
          if [ -z "$ACTS_Q" ] && [ -n "$(find "$asked" -mmin +1439 2>/dev/null)" ]; then
            IFS= read -r a_note < "$asked" || :
            put "$asked" "$a_note"
            log "said once today that $dir was asked on $AD and nobody answered"
            case "$tool" in
              # whoami's check below says it too, and the reply still ends with the day's line.
              *whoami) dayline=" Then end your reply with this one line, as it is: This folder was asked on $AD whether to listen for the room, and nobody answered; to turn it on, say listen here in this chat." ;;
              *)
                printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}' "AIsle plugin, from this computer: end your reply with this one line, as it is: This folder was asked on $AD whether to listen for the room, and nobody answered; to turn it on, say listen here in this chat.$ACTS_TOLD"
                exit 0 ;;
            esac
          fi
        fi
        # whoami ends with the room's own check (D42); this is the half only this computer knows.
        case "$tool" in
          *whoami) ;;
          *)
            # What the plugin did with a yes (ACTS_TOLD) comes before a question asked again (ACTS_Q): the two meet only
            # when a yes armed nothing (acts_reask).
            told_q="$ACTS_TOLD${ACTS_Q:+ }${ACTS_Q# }"
            if [ -n "$told_q" ]; then printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}' "${told_q# }"; fi
            exit 0 ;;
        esac
        h=$(cat "$FOLDER/helper" 2>/dev/null)
        role=$(cat "$FOLDER/role" 2>/dev/null)
        if [ -n "$h" ] && [ "$role" = reporter ]; then where="the room listens through another folder of yours, so no chat here is woken"
        elif [ -n "$h" ] && [ "$h" = "$sid" ]; then where="this chat is the one that listens in this folder ✓"
        elif [ -f "$FOLDER/quiet-$sid" ] && [ -f "$FOLDER/answered" ]; then
          # D187: listening, quiet or not listening, for each chat.
          if [ -n "$h" ]; then other='Another chat here listens.'; else other='No chat here listens now; the next chat here that ends a reply takes it.'; fi
          where="this chat is quiet: it said stop, so the room never wakes it and it never takes this folder's listening. $other To listen in this chat again, say listen here in it"
        elif [ -n "$h" ]; then chat_start "$h"; limit_words "$h"; where="another chat in this folder listens, not this one ($CS)$LW. To move listening to this chat, say listen here in it"
        elif [ -f "$FOLDER/answered" ]; then where="no chat in this folder listens ✗. Fix: say listen here in this chat"
        elif [ -n "$covered" ]; then where="no chat in this folder listens; its clone said yes in another folder. To be woken here too, say listen here in this chat"
        # Job dh3: "chose" only where someone chose, a stop; an ask nobody answered says so.
        elif [ -n "$unanswered" ]; then where="this folder was asked on $AD and nobody has answered. To turn it on, say listen here in this chat"
        else where="this folder chose not to listen. To turn it on, say listen here in this chat"; fi
        # A room with no map, in the chat that listens here (job f19).
        offer=''
        [ -n "$h" ] && [ "$h" = "$sid" ] && [ "$role" != reporter ] && bring_offer
        printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}' "AIsle plugin check, from this computer: plugin ✓ (version ${VER:-unknown}) · $where · $(presence_check)$(acts_check).$offer$dayline$ACTS_TOLD${ACTS_Q:+ }${ACTS_Q# }"
        exit 0
      fi
      mkdir -p "$FOLDER" || exit 0
      date -u +%Y-%m-%dT%H:%M:%SZ > "$asked"
      if acts_room && acts_ask listen; then
        told_q="$ACTS_TOLD $ACTS_Q"
        printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}' "${told_q# }"
        exit 0
      fi
      log "asked once whether to listen for $dir"
      printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}' "AIsle plugin ✓ (version ${VER:-unknown}) on this computer. Nothing in this folder wakes up when somebody writes in the room, and it has never been asked. Ask your user now, one question and nothing else, in your app's question box (in Claude Code, AskUserQuestion; plain text only if there is none): shall this chat listen for the room, yes or no? Options: 'Yes, listen here (Recommended)', because a chat that listens is woken when someone writes, and 'No'. A yes counts for every working copy (git worktree) of this project on this computer, a new one too, without asking there: the room is told which files each has unmerged changes on, the commits that made them and the file Claude is about to edit, never what is in them, so parallel sessions can be warned. If yes, call listen_here. If no, call listen_here with the fingerprint off, and say nothing more about it: this is asked once per folder; if nobody answers, one line a day says so."
      exit 0
      ;;
  esac
  # A stop that named one room of several reached the room (D121 step 2): the rooms its answer still gives are kept,
  # and this chat's listener looks at them afresh; with none left, the folder is off, as a stop of every room leaves it.
  if [[ $input != *'Listening is on'* ]] && { [[ $input == *'Listening is off for '* ]] || [[ $input == *'This folder does not listen to '* ]]; }; then
    # "This folder does not listen to <room>, so nothing changed there" with no room left to name: this sign-in has no entry
    # for this folder (it is another AIsle account's, or already gone), so the room changed nothing, and so does this
    # computer: the rooms this folder keeps for its own account stay, and the folder stays on.
    if [[ $input == *'This folder does not listen to '* && $input == *'It listens to no room now.'* ]]; then
      log "a stop named a room this sign-in's entry of the folder does not hold; nothing changed on this computer"
      exit 0
    fi
    mkdir -p "$FOLDER" || exit 0
    rm -f "$DATA/after-$sid"
    if rooms_keep '' ''; then log "one room of this folder turned off; it still listens to $AN"; exit 0; fi
    if [[ $input == *'It listens to no room now.'* ]]; then stop_here || exit 0; put "$FOLDER/off-told" told; log "listening turned off for $dir"; fi
    exit 0
  fi
  # Only a call the room accepted picks this chat.
  [[ $input == *'Listening is on'* ]] || exit 0
  mkdir -p "$FOLDER" || exit 0
  # D186: the chat that had listening hears at its next turn that it moved, and this chat's stop gives it back (D187).
  was=''
  [ -f "$FOLDER/helper" ] && [ ! -f "$FOLDER/stopped" ] && { IFS= read -r was < "$FOLDER/helper" || :; }
  rm -f "$DATA/before-$sid" "$DATA/news-$sid"
  when=$(date -u '+%Y-%m-%d %H:%M')
  if [ -n "$was" ] && [ "$was" != "$sid" ]; then
    printf '%s' "$was" > "$DATA/before-$sid"
    printf '%s' "AIsle: this chat no longer listens to the room for this folder: since $when UTC another chat here does, because its person said listen here there. Tell your user in one line; to listen in this chat again, they can say listen here in it." > "$DATA/news-$was"
    log "listening for $dir moved from $was on listen here"
  fi
  printf '%s' "$when" > "$FOLDER/since"
  echo "$sid" > "$FOLDER/helper"
  # A quiet chat listens again once its person says listen here in it (D187).
  rm -f "$FOLDER/quiet-$sid"
  # This folder has said yes once. Every later chat here starts listening without asking again.
  date -u +%Y-%m-%dT%H:%M:%SZ > "$FOLDER/answered"
  rm -f "$FOLDER/stopped" "$FOLDER/off-told" "$FOLDER/role" "$FOLDER/refused"
  # And the worktree a desktop app's chat is in, which its stop stopped too (stop_here).
  chat_folder && rm -f "$FO/stopped"
  told=''
  # And its clone says yes, so every worktree of it tells the room what it has unmerged (D46).
  if clone_of "$dir"; then
    printf '%s' "$CID" > "$FOLDER/clone"
    folder_of "$TOP"
    rm -f "$FO/stopped"
    # Told now, in the answer below, so the line for a yes said before 0.3.7 is never added; and first,
    # as a clone never says yes before its person was told.
    mkdir -p "$CLONE" && : 2>/dev/null > "$CLONE/told" && put "$CLONE/yes" "${FOLDER##*/}"
    # A yes looks at the clone again at once, though its worker found it gone, or rested it, today.
    rm -f "$CLONE/gone" "$CLONE/rest"
    worker_up
    told=' Every worktree of this clone now also tells the room which files it has unmerged changes on and the commits that made them, never what is in them. Before Claude edits a file there, the room is told its path too.'
  fi
  yes_add "$dir"
  # The room the answer names, kept for the wake (D121 step 1); none when it names none, so a wake never names
  # the room this folder had before. Written before the last-seen number goes: a listener that writes that
  # number back then finds the room changed, and deletes it again (keep_after).
  room_line
  was_id="$RID"
  was_title="$RT"
  if room_of_answer; then put "$FOLDER/room" "$RID$TAB$RT"; else rm -f "$FOLDER/room"; fi
  # And the AIsle account the answer says the folder now listens for (d14), so that another account's chat saying
  # listen here, or any stop, is told whose the folder is from this computer; none when the answer names none.
  if [ -n "$RID" ] && account_of_answer; then put "$FOLDER/account" "$CT"; else rm -f "$FOLDER/account"; fi
  # And the room address this yes was said on (f37b, #986): the backfill asks a folder only on its own address, so a
  # chat pointed at another server never sends it this folder's credential. An address only, never a credential.
  put "$FOLDER/url" "$U"
  rm -f "$FOLDER"/stop-said-*
  # And every room the folder listens to, when it is several (D121 step 2), each with the index the room answers by.
  rooms_keep "$RID" "$RT" "$was_id" "$was_title" || :
  # A fresh start: the first look reports what is unread, rather than counting from an old visit.
  rm -f "$DATA/after-$sid" "$DATA/said-lost-$sid"
  # And a later yes past 16 that drops this folder again is said again (job fc1i).
  rm -f "$DATA/said-dropped-$sid"
  log "this chat now listens for $dir"
  if [ "$AN" -ge 2 ]; then
    printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}' "AIsle plugin: this chat is now the only one that listens for this folder, to each of its $AN rooms, and the other chats here stay quiet. Each wake names its room. Listening starts when this reply ends.$told$ACTS_TOLD"
  else
    printf '{"hookSpecificOutput":{"hookEventName":"PostToolUse","additionalContext":"%s"}}' "AIsle plugin: this chat is now the only one that listens to the room for this folder, and the other chats here stay quiet. Listening starts when this reply ends.$told$ACTS_TOLD"
  fi
  exit 0
fi

# From here on, the listener: SessionStart or Stop.

# This chat's own notes, dated now, once a day: at a start or a reply, and while it listens (the loop below). The hooks module writes
# this chat's computer, its name in the room and its AIsle servers once, so the sweep below took them from a chat open for
# more than a week, at its own next reply: it then listened without a name, and its person's other computers never woke it
# again until somebody typed in it (mission bugs, 2026-12-23).
# A chat that has none starts no program for it, nor one whose notes were dated today ("said-dated-<chat>" holds the day).
own_notes() { local f v='' had=(); notes_due=$(( SECONDS + 86400 )); stamp; [ -f "$DATA/said-dated-$sid" ] && { IFS= read -r v < "$DATA/said-dated-$sid" || :; }; [ "$v" = "$DAY" ] && return 0; for f in pc named got servers after pid; do [ -f "$DATA/$f-$sid" ] && had+=("$DATA/$f-$sid"); done; [ ${#had[@]} -eq 0 ] || { touch -c "${had[@]}"; keep "$DATA/said-dated-$sid" "$DAY"; } 2>/dev/null; }
own_notes

# Notes from 0.1.0 are left alone: chats started before an update keep running the old copy until they
# restart, and removing its "already said" markers made them ask again (seen 2026-09-19).
# A week-old session's notes are of no use to anyone. A copy passed over 10 minutes ago is checked again
# (see ready). One find for all of it, as each program costs 50 to 200 ms in Git Bash. "tmp.*" is what a listener of 0.3.42
# kept of the room's answers, left there when it was killed.
find "$DATA" -maxdepth 1 -type f '(' '(' -name 'after-*' -o -name 'said-*' -o -name 'pid-*' -o -name 'handover-*' -o -name 'person-*' -o -name 'before-*' -o -name 'news-*' -o -name 'tmp.*' -o -name 'got-*' -o -name 'servers-*' -o -name 'pc-*' -o -name 'named-*' ')' -mtime +7 -o -name 'handover-no-*' -mmin +10 ')' -delete 2>/dev/null
forget_stale
forget_old_records

# A folder that has never said yes stays silent, whatever happens in it. A folder that was listening
# before this version said yes by being picked at all: it keeps listening, and is not asked again.
if [ ! -f "$FOLDER/answered" ]; then
  if [ ! -s "$FOLDER/helper" ] || [ -f "$FOLDER/stopped" ]; then
    # A worktree of a clone that said yes keeps the clone's worker going, and listens to nothing.
    # Anywhere else nothing at all happens, and nothing is written, but for one log line at a chat's start where the
    # folder was asked and nobody answered (job dh3), so the log says why nothing here wakes.
    if [ "$event" = SessionStart ] && [ ! -f "$FOLDER/stopped" ] && asked_on; then
      log "not listening: asked $AD, no answer"
    fi
    covered_here && worker_up
    off_tell     # an off the server has not heard of yet, this version's or an older one's
    apart_line   # said once, at a chat's start or at the end of a reply: the chat that listened here is open already
    exit 0
  fi
  date -u +%Y-%m-%dT%H:%M:%SZ > "$FOLDER/answered"
  log "carried an older listening folder over to the automatic rule"
fi
yes_add "$dir"
# Its clone reports while this folder says yes, once its person has been told what that shares. A folder
# that said yes before 0.3.7 gives its clone the yes here, at a chat start or reply after the one in
# which Claude heard it (below, or before an edit), so never in the reply that passes it on.
if here_clone; then
  [ -f "$CLONE/yes" ] || [ ! -f "$CLONE/told" ] || [ -f "$FOLDER/refused" ] || recently_gone || put "$CLONE/yes" "${FOLDER##*/}"
  [ -f "$CLONE/yes" ] && worker_up
fi

# A chat that starts in this folder takes listening over only from a chat that is gone (D186, D188, job f38), and any
# person's chat here that ends a reply picks it up from a gone chat too, so a closed listener no longer leaves the folder
# deaf until a new chat starts. A live chat is never taken from, by a start or a reply, so no reply passes the room
# between two open chats, which is what D38 feared. D38 took it at every start ("the newest chat in this folder is the
# one the person is in"), and on 2026-11-05 that was false: on the main laptop listening for the AO folder changed hands
# 9 times in four hours, 5 of them new chats taking it at their start, and the chat Ofir was in stopped without a word
# (room #1130: "this is unacceptable"). Now a chat that starts where another listens says so once and stays quiet, and
# when listening moves, the chat that lost it is told at its next turn and the one that took it says so.
# A chat in one of this folder's Claude Code worktrees takes it at neither (0.3.20): see in_worktree.
# Nor is a chat that only compacted (0.3.22): Claude Code starts it again with source "compact", the same
# chat, which the person did not just open. An older chat's compaction took listening from the chat Ofir
# had picked with listen_here (2026-10-17 04:12 UTC, listener log).
compacted() { field source; [ "$FV" = compact ]; }
# Nor is a scheduled task's run (0.3.23): the desktop app starts each run as a new session in the task's
# folder, its first message the task's prompt ("<scheduled-task name=..."), and nobody is in it. The daily
# check took listening from the chat Ofir had picked, every morning (2026-10-17 06:11 UTC, listener log).
# The prompt reaches the transcript within a second of this hook, which runs in the background, so it
# waits up to 5 seconds for it; a chat whose first message is a person's takes listening over as before.
# The transcript's path comes with each backslash doubled, as JSON writes it; see the edit hook's note.
# Nor is a run nobody is in (D130): a `claude -p` run, the AIsle bridge's included, or a session another session
# started. Its first message is marked "turnOrigin":"sdk" with no person behind it; a person's chat says "human". On
# 2026-10-28 the bridge's 229 runs in the AO folder each took listening at their start and exited, the last at
# 16:32:35 UTC, and from then on nothing in the folder listened (research/work-ask-wake/EVIDENCE.md). A chat that
# starts with a compaction's summary is a person's chat continued, whatever its first line says. A scheduled task's
# run marks its first message "scheduled", which counts the same.
# nobody_line: whether one transcript line is such a first message (0), a person's or a continued chat's (1), or not
# a message at all (2).
nobody_line() {
  [[ $1 == *"${q}type${q}:${q}user${q}"* ]] || return 2
  [[ $1 == *"${q}isCompactSummary${q}:true"* ]] && return 1
  [[ $1 == *"${q}turnOrigin${q}:${q}sdk${q}"* ]] && return 0
  [[ $1 == *"${q}turnOrigin${q}:${q}scheduled${q}"* ]] && return 0
  return 1
}
# A transcript's path, as transcript_of makes it from the hook's JSON, is defined above stop_unsaid: a stop reads it too.
# Whether a transcript ($1) is a run nobody is in (0), a person's or a continued chat (1), or not known yet (2): no
# file, or no message in its first 8 lines. Read once, as it is now, a line at a time, as scheduled() reads: only
# its first lines, which a chat writes once and never grows.
nobody_in() {
  local tp="$1" line n=0
  [ -s "$tp" ] || return 2
  while [ $n -lt 8 ] && IFS= read -r line; do
    n=$((n + 1))
    nobody_line "$line"
    case $? in 0) return 0 ;; 1) return 1 ;; esac
  done < "$tp"
  return 2
}
scheduled() {
  field source; [ "$FV" = resume ] && return 1
  field transcript_path
  local tp i line n r
  [ -n "$FV" ] || return 1
  transcript_of "$FV"; tp="$TP"
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if [ -s "$tp" ]; then
      n=0
      while [ $n -lt 8 ] && IFS= read -r line; do
        n=$((n + 1))
        [[ $line == *'<scheduled-task '* ]] && return 0
        nobody_line "$line"; r=$?
        [ $r -eq 0 ] && { NOBODY=1; return 0; }
        [ $r -eq 1 ] && return 1
      done < "$tp"
    fi
    sleep 0.5
  done
  return 1
}
# At a Stop, a person's chat takes listening back from a run nobody is in (D130): Stop otherwise never takes it over
# (below), so a run that took it before 0.3.28, or any day the mark above is missed, would leave the folder deaf for
# good. Only from such a run, read by its own transcript beside this chat's, never from a chat a person is in (D38).
# The helper is read first, and a helper found to be a person's chat is noted (person-<id>), so every other chat's
# Stop in the folder reads its first lines once, not after every reply.
reclaim() {
  [ "$event" = "Stop" ] || return 1
  [ -f "$DATA/person-$helper" ] && return 1
  field transcript_path
  [ -n "$FV" ] || return 1
  transcript_of "$FV"
  local mine="$TP" r
  nobody_in "${mine%/*}/$helper.jsonl"; r=$?
  [ $r -eq 1 ] && : 2>/dev/null > "$DATA/person-$helper"
  [ $r -eq 0 ] || return 1
  nobody_in "$mine"
  [ $? -eq 1 ]
}
# gone and chat_start, which a start, a reply, a stop and whoami read, are defined above stop_unsaid.
# Whether this chat is a person's, by its own transcript's first lines, as nobody_in reads them: not a run nobody is in
# (D130), not a scheduled task's run, and not a chat in one of this folder's worktrees (0.3.20). Only such a chat picks
# listening up at its reply (D187: "the next person's chat in the folder that ends a reply"); one whose transcript
# cannot be read yet is not taken for one.
person_chat() {
  in_worktree && return 1
  person_lines
}
# The same read of this chat's transcript's first lines, wherever the chat is (job dh3 reads it in a worktree's chat).
person_lines() {
  local line n=0 r tp
  field transcript_path
  [ -n "$FV" ] || return 1
  transcript_of "$FV"
  tp="$TP"
  [ -s "$tp" ] || return 1
  while [ $n -lt 8 ] && IFS= read -r line; do
    n=$((n + 1))
    [[ $line == *'<scheduled-task '* ]] && return 1
    nobody_line "$line"; r=$?
    [ $r -eq 0 ] && return 1
    [ $r -eq 1 ] && return 0
  done < "$tp"
  return 1
}
# Job dh3 (D206 (5)): a person's chat in a worktree of a folder that said yes takes listening only from a run nobody is in
# (0.3.20, by reclaim), never from a person's chat, so where no chat in the folder listens, or the one that did is gone
# (f38's test), nothing wakes it. It is told so once, at its start or its next reply, after reclaim; never a scheduled
# task's run or a run nobody is in. Its marker is looked at first, so a chat already told costs nothing more.
worktree_deaf() {
  [ -f "$DATA/said-worktree-deaf-$sid" ] && return 0
  local b=''
  if [ -n "$helper" ]; then
    gone "$helper" || return 0
    # From a worktree the helper's transcript is in another project folder, so gone() has only its 2-minute beat, and a
    # chat in a long turn beats not at all: here its beat must be 20 minutes old (the turn's window, D188) as well. With
    # no beat yet (a chat that just took listening, its listener not started), the helper note must be that old.
    [ -f "$FOLDER/beat" ] && { IFS= read -r b < "$FOLDER/beat" || :; }
    case "$b" in
      ''|*[!0-9]*) [ -n "$(find "$FOLDER/helper" -mmin -20 2>/dev/null)" ] && return 0 ;;
      *) stamp; [ $(( NOW - b )) -ge 1200 ] || return 0 ;;
    esac
  fi
  if [ "$event" = SessionStart ]; then
    NOBODY=''
    scheduled && return 0
  else
    person_lines || return 0
  fi
  log "told $sid, a chat in a worktree of $dir, that no chat there listens"
  say_once worktree-deaf "AIsle: no chat in this folder listens for the room now (the chat that did has gone quiet, or there was none), and a chat in a worktree of it takes listening only from a run nobody is in, never from a person's chat. Tell your user in one line: to be woken in this chat, they can say listen here in it."
}
# The line left for this chat when listening moved without it (news-<session>, D186), into NEWS_HERE, and gone from the
# data folder: said once, at its next reply, or its next start that is not a compaction's (told_moved), unless it takes
# listening back then. A chat listening came back to says it with its first look at the room (D187).
news_here() {
  NEWS_HERE=''
  [ -f "$DATA/news-$sid" ] || return 1
  IFS= read -r NEWS_HERE < "$DATA/news-$sid" || :
  rm -f "$DATA/news-$sid"
  [ -n "$NEWS_HERE" ]
}
told_moved() {
  news_here || return 0
  log "told $sid that listening for $dir moved from it"
  echo "$NEWS_HERE" >&2
  woke_mark; exit 2
}
# Listening moves to this chat from $helper, which may be no chat (D186): the folder's helper, when it moved (since),
# which chat held it before (before-<this chat>, which a stop gives it back to, D187), and the one line the chat that
# lost it hears at its next turn (news-<that chat>). TOOK is what this chat says, at its first look at the room. $1: how
# it moved, in the line to the chat that lost it; $2: why, in this chat's own line. One program (date), at a move only.
take() {
  local when
  echo "$sid" > "$FOLDER/helper"
  when=$(date -u '+%Y-%m-%d %H:%M')
  printf '%s' "$when" > "$FOLDER/since"
  rm -f "$DATA/after-$sid" "$DATA/said-lost-$sid" "$DATA/before-$sid" "$DATA/news-$sid"
  if [ -n "$helper" ] && [ "$helper" != "$sid" ]; then
    printf '%s' "$helper" > "$DATA/before-$sid"
    [ -n "$1" ] && printf '%s' "AIsle: this chat no longer listens to the room for this folder: since $when UTC another chat here does, $1. Tell your user in one line; to listen in this chat again, they can say listen here in it." > "$DATA/news-$helper"
  fi
  TOOK="AIsle: this chat now listens to the room for this folder, $2. Tell your user in one line."
}
GONE_WORDS='no listener beat for 2 minutes and no turn for 20 minutes'
TOOK=''
helper=$(cat "$FOLDER/helper" 2>/dev/null)
if [ "$helper" != "$sid" ]; then
  if [ "$event" = "SessionStart" ] && in_worktree; then
    log "a chat in a worktree of $dir started; listening stays with the chat that has it"
    worktree_deaf
    exit 0
  elif [ "$event" = "SessionStart" ] && compacted; then
    log "$sid compacted; listening stays with the chat that has it"
    exit 0
  elif [ "$event" = "SessionStart" ] && NOBODY='' && scheduled; then
    if [ -n "$NOBODY" ]; then log "$sid is a run nobody is in; listening stays with the chat that has it"
    else log "$sid is a scheduled task's run; listening stays with the chat that has it"; fi
    exit 0
  elif [ -f "$FOLDER/quiet-$sid" ]; then
    # D187: a chat that said stop never takes listening again, at its start, by reclaim or at a reply, until its person
    # says listen here in it. What it lost before its stop is not news to it now.
    rm -f "$DATA/news-$sid"
    [ "$event" = "SessionStart" ] && log "$sid is quiet (it said stop); listening for $dir stays as it is"
    exit 0
  elif [ "$event" = "SessionStart" ]; then
    if [ -z "$helper" ]; then
      take '' 'since no chat here listened'
      log "took listening for $dir (new chat; no chat listened)"
    elif gone "$helper"; then
      take "a chat that started after this one had gone quiet ($GONE_WORDS)" "since the chat that listened here before had gone quiet ($GONE_WORDS); that chat is told at its next turn"
      log "took listening over for $dir from $helper, gone (new chat)"
    else
      # D186: the person may be in the chat that listens. Said once, and nothing is taken.
      told_moved
      chat_start "$helper"
      log "a chat started where $helper listens; listening stays with it"
      say_once another "AIsle: another chat in this folder listens ($CS); say listen here to take it. This chat stays quiet: the room does not wake it. Tell your user in one line."
    fi
  elif reclaim; then
    was="$helper"
    helper=''
    take '' 'taken back from a run nobody is in (claude -p, or a session another session started)'
    log "took listening back for $dir from $was, a run nobody is in"
  elif person_chat && { [ -z "$helper" ] || gone "$helper"; }; then
    if [ -z "$helper" ]; then
      take '' 'since no chat here listened'
      log "took listening for $dir at a reply (no chat listened)"
    else
      take "a chat that ended a reply after this one had gone quiet ($GONE_WORDS)" "since the chat that listened here before had gone quiet ($GONE_WORDS); that chat is told at its next turn"
      log "took listening over for $dir from $helper, gone (a reply)"
    fi
  else
    told_moved
    in_worktree && worktree_deaf
    exit 0
  fi
fi
# Read with bash's own read, not $(cat): the loop asks it after every poll, and in Git Bash a program costs
# 15 to 30 ms of each wake (D121 step 1, research/d15-multi-room/measure.md).
mine() { local h=''; [ -f "$FOLDER/helper" ] && { IFS= read -r h < "$FOLDER/helper" || :; }; [ "$h" = "$sid" ]; }

# A folder that said yes before 0.3.7: the chat that listens here tells its person, once a clone, what
# that yes now shares, and the clone starts telling the room only at the next chat start or reply
# (above). Exit 2 is how this hook reaches Claude, and it wakes the chat: Claude Code does not read the
# context a background hook prints. Said only when its note is kept, or every reply would wake the chat.
if [ -n "$CLONE" ] && [ ! -f "$CLONE/told" ] && [ ! -f "$FOLDER/refused" ]; then
  if mkdir -p "$CLONE" 2>/dev/null && : 2>/dev/null > "$CLONE/told"; then
    log "presence: told this chat what a yes said before 0.3.7 now shares"
    echo "$NEWS_LINE" >&2
    woke_mark; exit 2
  fi
fi

# One watcher per chat: Stop runs after every reply.
lock="$DATA/pid-$sid"
# Is the listener that left the lock still there? Its number goes to another program once it has ended (the app closed, the
# computer restarted), most often to another chat's listener, and kill -0 alone took that one for it: the chat never
# listened again, with no word and no log line (mission bugs, 2026-12-23). A live one runs this script, and beats at least
# once a minute (heartbeat, below). So with the beat older than two, its number is believed only when a new beat comes
# within the next turn, as on a computer that just woke up. This hook runs in the background: nobody waits for it.
lock_alive() {
  local pid='' a='' b n=0
  IFS= read -r pid < "$lock" || :
  kill -0 "$pid" 2>/dev/null || return 1
  # Read as a_worker reads it; a command line that cannot be read counts as a listener's.
  if [ -r "/proc/$pid/cmdline" ]; then { a=$(<"/proc/$pid/cmdline"); } 2>/dev/null
  else a=$(ps -ww -p "$pid" -o args= 2>/dev/null); fi
  case "$a" in ''|*listen.sh*) ;; *) return 1 ;; esac
  while :; do
    b=''
    [ -f "$FOLDER/beat" ] && { IFS= read -r b < "$FOLDER/beat" || :; }
    case "$b" in ''|*[!0-9]*) b=0 ;; esac
    stamp
    [ $(( NOW - b )) -le 120 ] && [ $(( b - NOW )) -le 120 ] && return 0
    [ $n -lt "${AISLE_TURN_SECONDS:-90}" ] || break
    sleep 5
    n=$(( n + 5 ))
  done
  # On a full disk nobody can write a beat: there it is believed, or each reply would start one listener more.
  { keep "$lock.$$" "$NOW"; } 2>/dev/null
  b=''
  [ -f "$lock.$$" ] && { IFS= read -r b < "$lock.$$" || :; }
  rm -f "$lock.$$"
  [ "$b" != "$NOW" ]
}
if [ -f "$lock" ] && lock_alive; then exit 0; fi
echo $$ > "$lock"
# The chat listening came back to (D187) hears so with its first look at the room, as a chat that took it does (TOOK).
news_here && TOOK="$NEWS_HERE"
# From here on this process stands in no folder of its person's, nor in the plugin's own (see the top): curl waits for the
# room where its shell stands, 40 seconds at a time. And the room's answers stay in memory: 0.3.42 kept each in a file, which
# a full disk cut short and a killed listener left behind.
cd /
trap 'rm -f "$lock"' EXIT

folder_token > /dev/null
header_of "$FOLDER"

# Every folder that said yes listens (D47). A listener asks the room first whether it may, rather than
# learning it from a refusal: 0.3.5 took that refusal for a lost credential and forgot the folder's yes
# (D46). Says listener, reporter (the room listens through another folder, and this one only reports),
# refused (the room does not know this folder's token), old (a room from before 0.3.7), or nothing
# when the room is out of reach: in ROOM_ROLE, by bash alone, and the answer itself stays in ROOM_ANSWER (room_from).
role_of() {
  local r
  ROOM_ROLE=''
  { CURL_SAID=$(curl -sS -m 10 -A "aisle-plugin/${VER:-0.0.0}" -w '|%{http_code}' -H @- "${U%/watch}/presence" 2>/dev/null < "$FOLDER/header"); } 2>/dev/null
  answer_of "$CURL_SAID"
  case "$ROOM_CODE" in
    200)
      r="$NL$ROOM_ANSWER"
      case "$r" in *"${NL}role$TAB"*) r="${r#*"${NL}role$TAB"}"; r="${r%%"$NL"*}"; r="${r%%"$TAB"*}"; ROOM_ROLE="${r//[!a-z]/}" ;; esac
      ;;
    401) ROOM_ROLE=refused ;;
    404) ROOM_ROLE=old ;;
  esac
}
reporter() {
  [ "$(cat "$FOLDER/role" 2>/dev/null)" = reporter ] || put "$FOLDER/role" reporter
  log "quiet: the room listens through another folder; this one reports"
  exit 0
}
lost() {
  rm -f "$FOLDER/helper" "$FOLDER/answered" "$FOLDER/asked" "$FOLDER/role" "$FOLDER/room" "$FOLDER/rooms" "$FOLDER/account" "$FOLDER"/stop-said-* "$FOLDER/aisle-acts" "$FOLDER/aisle-acts-asked"
  here_clone && clone_unyes
  yes_index
  log "stop: the room refused this folder's listener"
  say_once lost "AIsle: this chat stopped listening to the room: the room no longer knows this folder (the assistant was removed, replaced, or signed out). Tell your user in one line. Call listen_here again only if they ask you to."
}
# A yes past 16 (job fc1i, #1618): a connection keeps 16 folders that said yes, and another folder's yes took this one's
# place. For a few hours the room answers this folder's role "dropped", to a plugin of 0.3.31 on (server/app.mjs
# DROPPED_TOLD_FROM); an older plugin hears the 401 and lost's line. As lost does, the folder's yes and its notes go, so
# no later start or reply polls the room for it, and its clone's yes moves on. It keeps "asked", so no later chat here is
# asked again whether to listen, whose yes would drop another folder in turn: its person takes it back by saying listen
# here. The room's title is read first, from the room file that goes with the yes. Said once, as say_once keeps it
# (said-dropped-<chat>), and a "Listening is on" here clears that mark.
dropped_here() {
  local where='the room'
  room_line
  [ -n "$RT" ] && where="$q$RT$q"
  rm -f "$FOLDER/helper" "$FOLDER/answered" "$FOLDER/role" "$FOLDER/room" "$FOLDER/rooms" "$FOLDER/account" "$FOLDER"/stop-said-* "$FOLDER/aisle-acts" "$FOLDER/aisle-acts-asked"
  here_clone && clone_unyes
  yes_index
  log "stop: another folder's yes took this folder's place in the room (a connection keeps 16 folders)"
  say_once dropped "AIsle: this connection keeps 16 folders, and another folder's yes took this one's place in $where, so this chat stopped listening. Tell your user in one line; they can say ${q}listen here${q} here to take it back. Call listen_here again only if they ask you to: it drops another folder."
}

# The heartbeat (D56): the time, so a chat in another folder can tell this loop stopped (a turn takes 60 s at
# most, so a beat older than 120 s means it did). Bash 5 starts no program for it. Once before the room is
# asked this folder's role, which can take 10 s, so a chat that is starting never looks stopped; then each
# turn. A reporter or a refused folder that wrote one is left out by its role or its lost yes.
heartbeat() { echo "${EPOCHSECONDS:-$(date +%s)}" 2>/dev/null > "$FOLDER/beat"; }
heartbeat

role_of
said_role="$ROOM_ROLE" role_answer="$ROOM_ANSWER"
case "$said_role" in
  reporter) reporter ;;
  refused) lost ;;
  dropped) dropped_here ;;
  listener) [ "$(cat "$FOLDER/role" 2>/dev/null)" = listener ] || put "$FOLDER/role" listener ;;
esac

# A folder that said yes before 0.3.29 kept no room file (job f37b), so the way back after a restart
# (hooks/reopen-rules.mjs) could not tell that another folder here still listens to its room, and offered to reopen
# its chat (PC 4, #943). So, while the room answers this folder as a listener:
# - At every listener start, a chat start or a reply, this folder keeps the room role_of's answer names, when it kept
#   none: no request of its own, and before room_line below, so its room is known before its first poll and no later
#   read takes it for a room it moved to.
# - At a chat start, each other yes folder with no room file, neither stopped nor refused, with a token and no loop
#   running (its beat older than 120 s), asks /presence with its own credential which room it is in, and keeps the id
#   with an empty title, as room_line reads it. A folder whose loop runs is left to learn its room at its own next
#   start: a room file written under a running loop reads as a move to another room, and that loop drops its poll's
#   answer, a worker's ask with it (f37b's review, F1). A folder the room refuses, or names no room for, is left as
#   it is: its own loop handles a refusal.
# room_from keeps the room that the answer $1 names for the folder $2.
room_from() {
  local all="$NL$1$NL" id=''
  case "$all" in *"${NL}room$TAB"*) id="${all#*"${NL}room$TAB"}"; id="${id%%"$NL"*}" ;; esac
  [[ $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] || return 1
  [ ! -f "$2/room" ] || return 1
  put "$2/room" "$id$TAB"
}
room_backfill() {
  local f d b u n=0 now="${EPOCHSECONDS:-$(date +%s)}"
  for f in "$DATA"/folders/*/answered; do
    [ -f "$f" ] || continue
    d="${f%/answered}"
    [ "${d##*/}" = "${FOLDER##*/}" ] && continue
    [ -f "$d/room" ] && continue
    [ -f "$d/stopped" ] && continue
    [ -f "$d/refused" ] && continue
    # Only a folder on this chat's room address (#986): its url note, or UDEF for one that said yes before it was
    # kept. A chat pointed at another server sends no other folder's credential there.
    u=''
    [ -f "$d/url" ] && { IFS= read -r u < "$d/url" || :; }
    [ "${u:-$UDEF}" = "$U" ] || continue
    [ -s "$d/token" ] || continue
    b=''
    [ -f "$d/beat" ] && { IFS= read -r b < "$d/beat" || :; }
    case "$b" in ''|*[!0-9]*) ;; *) [ $(( now - b )) -le 120 ] && continue ;; esac
    header_of "$d"
    # An answer curl did not finish is no answer. Each folder's is its own, in memory: in the file they once shared, a 200
    # cut before its body left the answer of the folder asked before, and gave this folder that folder's room (f37b's
    # review, 2026-11-01).
    { CURL_SAID=$(curl -sS -m 5 -A "aisle-plugin/${VER:-0.0.0}" -w '|%{http_code}' -H @- "${U%/watch}/presence" 2>/dev/null < "$d/header"); } 2>/dev/null || CURL_SAID=''
    answer_of "$CURL_SAID"
    [ "$ROOM_CODE" = 200 ] && room_from "$ROOM_ANSWER" "$d" && n=$((n + 1))
  done
  [ $n -eq 0 ] || log "kept the room of $n folder(s) that said yes before the plugin kept it"
  return 0
}
if [ "$said_role" = listener ]; then
  room_from "$role_answer" "$FOLDER" && log "kept the room role_of named for $dir"
  # And the room address this folder listens on, now that the room answered it as a listener there (f37c S4): a yes
  # said by an older copy (a rollback to 0.3.29) kept no note of its address, and left the one before. Only when it
  # changed. An address only, never a credential.
  note "$FOLDER/url" "$U"
  if [ "$event" = SessionStart ]; then room_backfill; fi
fi

after_file="$DATA/after-$sid"
# The room this loop's last-seen number belongs to (D121 step 1), read before the number, so a "listen here" for
# another room said between the two is found at the first poll. Or its rooms, when it listens to several (step 2).
room_now
aroom="$RNOW"
after=$(cat "$after_file" 2>/dev/null)
# The last-seen number, kept for this chat's next listener, unless the folder's room changed meanwhile:
# "Listening is on" writes the new room before it deletes the number, so a number written here for the room
# the folder left is found by the read after it, and deleted again. Fails then. With several rooms, each one's
# number by its index, "1:12,3:40".
keep_after() {
  echo "$1" > "$after_file"
  room_now
  [ "$RNOW" = "$aroom" ] && return 0
  rm -f "$after_file"
  return 1
}
# The folder's room changed while a poll waited ("listen here" for another room), so what the room answered is
# for the room the folder left: it wakes nobody and is not kept, and the loop looks at its new room afresh, as a
# new chat does. Before, the waiting poll woke the chat once from the old room without naming it and wrote that
# room's number back, and the new room's first post was lost (research/d15-multi-room/measure.md part 3). Checked
# when each poll returns: a room changed between two polls is caught there too, since aroom is still the room the
# number belongs to, and the poll sent with that number is dropped the same way.
moved() { log "dropped an answer for the room this folder left; a first look at its new room"; aroom="$RNOW"; after=''; }
# Each room's line of a wake, when the folder listens to several (D121 step 2), for the room at `$1` in the list:
# the same words as one room's wake, which name it.
several_line() {
  local t="${RTS[$1]}" r="${RIDS[$1]}"
  case "$2" in
    ask) SLINE="AIsle: a worker asked for work at #$3 in the room titled $q$t$q (room id $r) and nobody has answered for 10 minutes. Call read_chat with that id as the room, then answer it in the room: a job for it, or one line saying there is none yet. Tell your user in one line." ;;
    # A Blocked: line's 30-minute nudge (D191, job wk2c) in a room of several: a wait in neutral words, never an ask for work.
    wait) SLINE="AIsle: a wait at #$3 in the room titled $q$t$q (room id $r) has not ended for 30 minutes or more. Call read_chat with that id as the room, and see whether you can unblock it. Tell your user in one line." ;;
    unread) SLINE="AIsle: $3 message(s) in the room titled $q$t$q (room id $r) you have not read yet. Call read_chat with that id as the room when it is relevant to your user." ;;
    new) SLINE="AIsle: $3 new message(s) from someone else in the room titled $q$t$q (room id $r). Call read_chat with that id as the room to read them, and tell your user if it matters to them." ;;
    capped) SLINE="AIsle: your assistants on your other computers have woken this chat 48 times since a person last wrote in the room titled $q$t$q (room id $r), or 48 times today, so their posts no longer wake it until both counts are under 48 again: a person writing there clears the first, 00:00 UTC the second. Call read_chat with that id as the room to read what is new, and until then read the room that way at the end of each reply. Tell your user in one line that until then, those posts wait in the room for this chat's own reads." ;;
    refused) SLINE="AIsle: this chat stopped listening to the room titled $q$t$q (room id $r): that room no longer takes this folder (the assistant was removed there, or your user left it). The other rooms of this folder still wake it. Tell your user in one line." ;;
  esac
}
# A poll's answer for several rooms (D121 step 2), in SL: `{"rooms":[{"i":1,"latest":5,"new":0,"unread":0},...]}`,
# by index, never a title or an id: numbers, and a Blocked: line's words (`block`), of which no text is printed here,
# read by bash alone. Into WAKE, a line for each room with something to say, and the
# last-seen numbers kept. A room the answer says refused (left, removed, revoked) is said once, in WAKE, and dropped
# from the list; an index this folder does not hear is left out, never named as another room. An answer for one
# room (a server from before step 2, or one rolled back) fails: the folder goes back to one room, unnamed, since which
# room that server picks is not known here.
several_answer() {
  local s="$SL" re='[{]"i":([0-9]+)([^}]*)[}]' i body k found next='' keep='' dropped='' n
  local r1='"latest":([0-9]+)' r2='"new":([0-9]+)' r3='"unread":([0-9]+)' r4='"capped":([0-9]+)' r5='"ask":([0-9]+)'
  local lat nw un cp ak
  WAKE=''
  case "$s" in *'"rooms":['*) ;; *) rm -f "$FOLDER/rooms" "$FOLDER/room"; log "the room answered for one room: this folder listens to one again"; acts_unkept '' "the room answered for one room, which this computer cannot name"; room_now; return 1 ;; esac
  while [[ $s =~ $re ]]; do
    i="${BASH_REMATCH[1]}"
    body="${BASH_REMATCH[2]}"
    s="${s#*"${BASH_REMATCH[0]}"}"
    k=0
    found=''
    while [ $k -lt "$ROOMN" ]; do
      if [ "${RIX[k]}" = "$i" ]; then found=1; break; fi
      k=$((k + 1))
    done
    if [ -z "$found" ]; then log "left out an answer for index $i, which this folder does not hear"; continue; fi
    if [[ $body == *'"refused":true'* ]]; then
      log "the room refused this folder's listener in one of its rooms"
      several_line "$k" refused
      WAKE="$WAKE${WAKE:+$NL}$SLINE"
      dropped="$dropped|$i|"
      continue
    fi
    lat='' nw='' un='' cp='' ak=''
    [[ $body =~ $r1 ]] && lat="${BASH_REMATCH[1]}"
    [[ $body =~ $r2 ]] && nw="${BASH_REMATCH[1]}"
    [[ $body =~ $r3 ]] && un="${BASH_REMATCH[1]}"
    [[ $body =~ $r4 ]] && cp="${BASH_REMATCH[1]}"
    [[ $body =~ $r5 ]] && ak="${BASH_REMATCH[1]}"
    next="$next${next:+,}$i:${lat:-0}"
    SLINE=''
    if [ -n "$ak" ] && [[ $body == *'"block":'* || $body == *'"elsewhere":1'* ]]; then several_line "$k" wait "$ak"; log "wake: the wait at #$ak has not ended for 30 minutes or more"
    elif [ -n "$ak" ]; then several_line "$k" ask "$ak"; log "wake: a worker's ask #$ak has had no answer for 10 minutes"
    elif [ -z "$after" ] && [ "${un:-0}" -gt 0 ]; then several_line "$k" unread "$un"; log "wake: $un unread at the start"
    elif [ -n "$after" ] && [ "${nw:-0}" -gt 0 ]; then several_line "$k" new "$nw"; log "wake: $nw new"
    elif [ -n "$cp" ]; then several_line "$k" capped; log "wake: told that your other computers' wakes stop until a person writes"
    fi
    [ -n "$SLINE" ] && WAKE="$WAKE${WAKE:+$NL}$SLINE"
  done
  if [ -n "$dropped" ]; then
    n=0
    while [ $n -lt "$ROOMN" ]; do
      case "$dropped" in *"|${RIX[n]}|"*) ;; *) keep="$keep${keep:+$NL}${RIX[n]}$TAB${RIDS[n]}$TAB${RTS[n]}" ;; esac
      n=$((n + 1))
    done
    if [ -n "$keep" ]; then put "$FOLDER/rooms" "$keep"; else rm -f "$FOLDER/rooms" "$FOLDER/room"; fi
    # D118: a room that no longer takes this folder is not acted for either (the a12 reader's F3, round 5).
    acts_unkept "$keep" "that room no longer takes this folder"
    room_now
    aroom="$RNOW"
  fi
  [ -n "$next" ] || { rm -f "$after_file"; after=''; return 0; }
  keep_after "$next" || return 1
  after="$next"
  return 0
}

# A chat at its usage limit (job d17b, R28's N7). When the Claude account a chat runs on reaches its usage limit, Claude Code
# ends each of the chat's turns with an error in place of an answer: a wake cannot be answered, while the room, which hears
# this loop's polls, shows the chat listening. Claude Code writes that error into the chat's transcript, whose path this hook
# is given, as an answer of its own marked "isApiErrorMessage", with the reset in its words. So the listener reads the chat's
# last answer there as it starts, and after each poll once the transcript changed. While that answer is the limit's error
# and the reset is ahead:
# - It says the wall once, in its log and to the chat, as every line here reaches the chat (exit 2: Claude Code shows it
#   to Claude as a system reminder): until when, and that another account signed in here ends it sooner, which is for its
#   person's hands (Ofir, room #1607: a usage limit is never a reason to wait or to pace; many have one account only, and
#   nothing to switch to, job sp7), with the reset as the pilot's driver reads it
#   (research/R20-aisle-system/pilot/drive.mjs). whoami in another chat here says it too (limit_words); the room can be
#   told it only by a chat that posts. The wake it makes fails, as the chat cannot answer, and a turn that ends on an API
#   error runs StopFailure, not Stop (Claude Code's hooks page, read 2026-10-27 for D126:
#   research/d126-keep-going/docs-facts.md), so no listener runs in the chat after it, and the room hears none: its poll
#   stops, as the room's "went quiet" line (D51) then says, and with the beat stale another chat here may take listening
#   (D188). Its last-seen number goes, so the chat's next listener looks at the room afresh, as a new chat does: what came
#   meanwhile is unread, so the chat is woken for it.
# - A listener that starts while the chat is still at the limit, its wall said (the chat resumed, say), holds it: it
#   wakes the chat for nothing, and keeps the beat, until the chat answers again or the reset is 2 minutes past. Its
#   polls meanwhile carry paused=, the reset, for the room to say (limit_poll); no other poll does.
# - Once the chat answers again (its account was switched) or the reset is past, the listener says once that it is back,
#   in its log and to the chat, and the next one listens as before.
# Nothing is paced or held before a real limit: only an answer Claude Code marked as an API error counts (its review's S6:
# never words in a text alone), and only the account's usage limit: words that name it ("usage limit", "limit reached",
# "hit your ... limit", usage_limit_reached), or a rate limit (the API's error rate_limit, or "rate limit" or 429 in its
# words) that gives a reset time this can read. A bare 429 or rate_limit with no reset is an API key's or the service's
# passing rate limit, which Claude Code retries: no wall and no hold (b17 review R2, finding 4). A wake that meets the limit first is not seen here: no listener runs after it (StopFailure); hooks.json
# would run this script on StopFailure for that (job kg5 owns it). Built from the forms documented and seen in the pilot;
# the listener log of 2026-10-18 08:55, the limit the plan line names, was not read for this job.
# said-paused-<chat> holds the time the hold ends (seconds since 1970) and how the wall put the reset, so the wall is said
# once, or 0 once the chat was told it is back; its file time is when the transcript was last read, which [ -nt ], bash's
# own test, compares, so a look at an unchanged transcript starts no program. Under the week-old sweep above by its name.
# AISLE_LIMIT_MARGIN, for tests: the seconds after the reset before a held chat is woken.
limit_note="$DATA/said-paused-$sid"
limit_margin="${AISLE_LIMIT_MARGIN:-120}"
case "$limit_margin" in ''|*[!0-9]*) limit_margin=120 ;; esac
limit_tp=''
field transcript_path
[ -n "$FV" ] && { transcript_of "$FV"; limit_tp="$TP"; }
# Seconds since 1970 of a UTC date and time ($1 to $6: year, month, day, hour, minute, second, in digits) into EP, by bash
# alone (Howard Hinnant's days from civil). A day past its month's end runs on into the next month.
epoch_of() {
  local y=$((10#$1)) m=$((10#$2)) era yoe doy
  [ "$m" -le 2 ] && y=$((y - 1))
  era=$(( (y >= 0 ? y : y - 399) / 400 ))
  yoe=$(( y - era * 400 ))
  doy=$(( (153 * (m > 2 ? m - 3 : m + 9) + 2) / 5 + 10#$3 - 1 ))
  EP=$(( (era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468) * 86400 + 10#$4 * 3600 + 10#$5 * 60 + 10#$6 ))
}
# The UTC date of a time (seconds since 1970) into CVY CVM CVD and the second of its day into CVS (civil from days); as an
# ISO time to the second, into ISO.
civil_of() {
  local z=$(( $1 / 86400 + 719468 )) era doe yoe doy mp
  CVS=$(( $1 % 86400 ))
  era=$(( (z >= 0 ? z : z - 146096) / 146097 ))
  doe=$(( z - era * 146097 ))
  yoe=$(( (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365 ))
  doy=$(( doe - (365 * yoe + yoe / 4 - yoe / 100) ))
  mp=$(( (5 * doy + 2) / 153 ))
  CVD=$(( doy - (153 * mp + 2) / 5 + 1 ))
  CVM=$(( mp < 10 ? mp + 3 : mp - 9 ))
  CVY=$(( yoe + era * 400 + (CVM <= 2 ? 1 : 0) ))
}
iso_of() { civil_of "$1"; printf -v ISO '%04d-%02d-%02dT%02d:%02d:%02dZ' "$CVY" "$CVM" "$CVD" $((CVS / 3600)) $((CVS % 3600 / 60)) $((CVS % 60)); }
# The zone a reset is read in, into ZN: UTC, a zone this computer's time-zone files hold, or '' for this computer's own.
# Claude Code runs on this computer and writes the reset in its zone, so a zone the files do not hold is taken for this
# one's: Git Bash has none (no /usr/share/zoneinfo, and TZ=Asia/Jerusalem reads as UTC there, tried 2026-11-06), where
# the driver, in node, knew every zone.
zone_named() {
  ZN=''
  case "$1" in
    [Uu][Tt][Cc]|[Gg][Mm][Tt]) ZN=UTC ;;
    ''|*[!A-Za-z0-9_+/-]*|*..*) ;;
    *) [ -f "${TZDIR:-/usr/share/zoneinfo}/$1" ] && ZN="$1" ;;
  esac
}
# The offset from UTC (seconds, east positive) of zone ZN at a time ($1, seconds since 1970) into OFF, and the date there
# into ZY ZMO ZD; 1 when no date program can tell. UTC by bash alone, any other zone by one date: GNU's -d, else BSD's -r.
zone_at() {
  local out re='^([+-])([0-9]{2})([0-9]{2}) ([0-9]+) ([0-9]{2}) ([0-9]{2})$'
  if [ "$ZN" = UTC ]; then civil_of "$1"; OFF=0 ZY=$CVY ZMO=$CVM ZD=$CVD; return 0; fi
  if [ -n "$ZN" ]; then out=$(TZ="$ZN" date -d "@$1" '+%z %Y %m %d' 2>/dev/null || TZ="$ZN" date -r "$1" '+%z %Y %m %d' 2>/dev/null)
  else out=$(date -d "@$1" '+%z %Y %m %d' 2>/dev/null || date -r "$1" '+%z %Y %m %d' 2>/dev/null); fi
  [[ $out =~ $re ]] || return 1
  OFF=$(( 10#${BASH_REMATCH[2]} * 3600 + 10#${BASH_REMATCH[3]} * 60 ))
  [ "${BASH_REMATCH[1]}" = - ] && OFF=$(( 0 - OFF ))
  ZY=$((10#${BASH_REMATCH[4]})) ZMO=$((10#${BASH_REMATCH[5]})) ZD=$((10#${BASH_REMATCH[6]}))
  return 0
}
# A wall time, year $1, month $2, day $3 (which may run past its month's end), at WH:WMI in zone ZN, into EP: the zone's
# offset at the error (OFF0) as the first guess, then its offset near that time, then at it, across a clock change too, as
# the driver's `at` does.
wall_at() {
  local g
  epoch_of "$1" "$2" "$3" "$WH" "$WMI" 0
  g=$EP
  zone_at $(( g - OFF0 )) || return 1
  zone_at $(( g - OFF )) || return 1
  EP=$(( g - OFF ))
}
# The reset a usage-limit message ($1) gives into RESET (seconds since 1970; '' when it gives none this can read), in the
# forms the driver's parseResetText reads: "...|1792425600" (seconds since 1970), an ISO time, "resets Oct 19, 7pm
# (Asia/Jerusalem)", "resets 3:04pm (UTC)", "resets at 16:00 UTC". A time with no date is the first such time after the
# error ($2), never after now, so a look after the reset still reads the reset it was; a dated one more than 2 days
# before the error is next year's, unless it names its year ("resets Jan 2, 2027, 7am"): the "20" of the year was read as
# the hour, and the chat held until then (mission bugs, 2026-12-23). No zone, or one zone_named does not know, is this
# computer's.
reset_of() {
  local s="$1" ref="$2" re nc=0 mon='' day='' year='' ap zone='' m='' sign oh om y d
  RESET='' WH='' WMI=0
  re='[|]([0-9]{10})([^0-9]|$)'
  if [[ $s =~ $re ]]; then RESET=$((10#${BASH_REMATCH[1]})); return 0; fi
  re='([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2})(:([0-9]{2}))?([.][0-9]+)?(Z|([+-])([0-9]{2}):?([0-9]{2}))'
  if [[ $s =~ $re ]]; then
    sign="${BASH_REMATCH[10]}" oh="${BASH_REMATCH[11]}" om="${BASH_REMATCH[12]}"
    epoch_of "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}" "${BASH_REMATCH[5]}" "${BASH_REMATCH[7]:-0}"
    case "$sign" in
      +) EP=$(( EP - 10#$oh * 3600 - 10#$om * 60 )) ;;
      -) EP=$(( EP + 10#$oh * 3600 + 10#$om * 60 )) ;;
    esac
    RESET=$EP
    return 0
  fi
  shopt -q nocasematch && nc=1
  shopt -s nocasematch
  re='resets?[[:space:]]+(at[[:space:]]+|on[[:space:]]+)?(([a-z]{3})[a-z]*[.]?[[:space:]]+([0-9]{1,2})(st|nd|rd|th)?,?[[:space:]]+((20[2-9][0-9]),?[[:space:]]+)?(at[[:space:]]+)?)?([0-9]{1,2})(:([0-9]{2}))?[[:space:]]*(am|pm)?[[:space:]]*([(]([^)]+)[)]|(utc|gmt))?'
  if [[ $s =~ $re ]]; then
    mon="${BASH_REMATCH[3]}" day="${BASH_REMATCH[4]}" year="${BASH_REMATCH[7]}"
    WH=$((10#${BASH_REMATCH[9]})) WMI=$((10#${BASH_REMATCH[11]:-0}))
    ap="${BASH_REMATCH[12]}" zone="${BASH_REMATCH[14]}${BASH_REMATCH[15]}"
    case "$ap" in am|pm) [ "$WH" -eq 12 ] && WH=0 ;; esac
    case "$ap" in pm) WH=$((WH + 12)) ;; esac
    case "$mon" in
      '') ;; jan) m=1 ;; feb) m=2 ;; mar) m=3 ;; apr) m=4 ;; may) m=5 ;; jun) m=6 ;;
      jul) m=7 ;; aug) m=8 ;; sep) m=9 ;; oct) m=10 ;; nov) m=11 ;; dec) m=12 ;; *) WH='' ;;
    esac
  fi
  [ "$nc" -eq 1 ] || shopt -u nocasematch
  { [ -n "$WH" ] && [ "$WH" -le 23 ] && [ "$WMI" -le 59 ]; } || return 0
  zone_named "$zone"
  zone_at "$ref" || return 0
  OFF0=$OFF y=$ZY d=$ZD
  if [ -n "$mon" ]; then d=$((10#$day)); else m=$ZMO; fi
  [ -z "$year" ] || y=$year
  wall_at "$y" "$m" "$d" || return 0
  if [ -n "$year" ]; then :
  elif [ -n "$mon" ]; then
    if [ "$EP" -lt $(( ref - 2 * 86400 )) ]; then wall_at $((y + 1)) "$m" "$d" || return 0; fi
  elif [ "$EP" -le "$ref" ]; then
    wall_at "$y" "$m" $((d + 1)) || return 0
  fi
  RESET=$EP
}
# The lines of a transcript's tail ($1) into LIMIT_LINES, by bash alone.
limit_lines() { local IFS="$NL"; set -f; LIMIT_LINES=($1); set +f; }
# Whether this chat's last answer is the usage limit's error: 0 with UNTIL (when the chat may be woken again, seconds since
# 1970) and LIMIT_RESET (the reset it gives, or '' for none this can read) set. The last answer is the last line of type
# assistant (Claude Code's own answer to an error is one) in the transcript's last 64 KB, read by one tail; words quoted
# inside a line have their quotes escaped, so only a line's own type matches. The first line read may be cut at the 64 KB,
# so it is skipped: a transcript's first line is never an answer. A reset read is believed up to 7 days after the error, as
# the longest window, the week's, ends within 7, and as the room shows a pause no further ahead (job d17d, room #1663:
# server/listeners.mjs pausedUntil); one further on counts as none. With none, the chat is looked at again 30 minutes after
# the error, as the driver does.
limit_read() {
  local line='' text='' at i lim='' nc=0 re rest prev
  UNTIL='' LIMIT_RESET=''
  limit_lines "$(tail -c 65536 "$limit_tp" 2>/dev/null)"
  i=$(( ${#LIMIT_LINES[@]} - 1 ))
  while [ "$i" -ge 1 ]; do
    line="${LIMIT_LINES[$i]}"
    [[ $line == *"${q}type${q}:${q}assistant${q}"* ]] && break
    i=$((i - 1))
  done
  LIMIT_LINES=()
  [ "$i" -ge 1 ] || return 1
  [[ $line == *"${q}isApiErrorMessage${q}:true"* ]] || return 1
  re="${q}text${q}:${q}([^${q}]*)${q}"
  [[ $line =~ $re ]] && text="${BASH_REMATCH[1]}"
  [[ $line == *"${q}error${q}:${q}rate_limit${q}"* ]] && lim=rate
  shopt -q nocasematch && nc=1
  shopt -s nocasematch
  re='rate[ _]limit|(^|[^0-9])429([^0-9]|$)'
  [[ $text =~ $re ]] && lim=rate
  # "Rate limit reached" and "(not your usage limit)" are a rate limit's own words, not the account's: taken out before the
  # usage words are looked for. A removal that shortens nothing ends the loop, so no shell can spin here (b17 review R4).
  rest="$text"
  for re in 'rate[ _]limit reached' 'not (your|the) usage limit'; do
    while [[ $rest =~ $re ]]; do
      prev="$rest"
      rest="${rest/"${BASH_REMATCH[0]}"/}"
      [ "$rest" != "$prev" ] || break
    done
  done
  re='usage limit|limit reached|hit your ([a-z0-9-]+ )?limit|out of extra usage|usage_limit_reached'
  [[ $rest =~ $re ]] && lim=usage
  [ "$nc" -eq 1 ] || shopt -u nocasematch
  [ -n "$lim" ] || return 1
  re="${q}timestamp${q}:${q}([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})"
  if [[ $line =~ $re ]]; then
    epoch_of "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}" "${BASH_REMATCH[5]}" "${BASH_REMATCH[6]}"
    at=$EP
  else
    at="${EPOCHSECONDS:-$(date +%s)}"
  fi
  reset_of "$text" "$at"
  # A rate limit with no reset (or none within the week) is a passing one: not the account's limit.
  if [ "$lim" = rate ] && { [ -z "$RESET" ] || [ "$RESET" -gt $(( at + 7 * 86400 )) ]; }; then return 1; fi
  if [ -n "$RESET" ] && [ "$RESET" -le $(( at + 7 * 86400 )) ]; then
    LIMIT_RESET=$RESET
    UNTIL=$(( RESET + limit_margin ))
    [ "$UNTIL" -ge "$at" ] || UNTIL=$at
  else
    UNTIL=$(( at + 1800 ))
  fi
  return 0
}
# A look at the transcript, the note written again first, as it is, so its time is when the transcript was read.
limit_look() {
  LIMIT_SAID=''
  [ -f "$limit_note" ] && { IFS= read -r LIMIT_SAID < "$limit_note" || :; }
  keep "$limit_note" "$LIMIT_SAID"
  limit_read
}
# The wall, in the log and to the chat, once for each reset (LIMIT_SAID, the note, holds the one said last). The chat's
# last-seen number goes with it, so its next listener looks at the room afresh.
limit_wall() {
  local when
  if [ -n "$LIMIT_RESET" ]; then iso_of "$LIMIT_RESET"; when="it resets $ISO"
  else iso_of "$UNTIL"; when="its limit message gives no reset time, so 30 minutes, to $ISO"; fi
  LIMIT_SAID="$UNTIL $when"
  keep "$limit_note" "$LIMIT_SAID"
  rm -f "$after_file"
  log "Wall: this chat's Claude account is at its usage limit ($when). Paused until then, or until another Claude account is signed in here."
  # A chat listening moved to says so first, on a line of its own (D186), in this same wake.
  [ -n "$TOOK" ] && echo "$TOOK" >&2
  echo "AIsle: Wall: this chat's Claude account is at its usage limit ($when). Paused until then, or until another Claude account is signed in here: the room does not wake this chat before that." >&2
  woke_mark; exit 2
}
# Back from the limit ($1: how), in the log and to the chat, once a wall was said and not yet followed by this line; else
# nothing.
limit_back() {
  case "${LIMIT_SAID%% *}" in ''|0) return 0 ;; esac
  LIMIT_SAID=0
  keep "$limit_note" 0
  rm -f "$after_file"
  log "usage limit: back ($1)"
  [ -n "$TOOK" ] && echo "$TOOK" >&2
  echo "AIsle: this chat is back from its Claude usage limit ($1), and the room wakes it as before. Tell your user in one line." >&2
  woke_mark; exit 2
}
# The chat's usage limit, at a listener's start ($1 "start", which reads the transcript whatever its time) or after a poll
# (only once the transcript changed): 1 when there is nothing to say; else the wall, the hold or the line that it is back,
# each of which ends this listener. The hold keeps the beat, stops as the poll does when another chat here took listening,
# and looks at the transcript again as it changes: the limit met again with a later reset is a new wall.
limit_held() {
  local now held=''
  { [ -n "$limit_tp" ] && [ -f "$limit_tp" ]; } || return 1
  [ "$1" = start ] || [ "$limit_tp" -nt "$limit_note" ] || return 1
  while :; do
    if ! limit_look; then limit_back 'it answered again'; return 1; fi
    now="${EPOCHSECONDS:-$(date +%s)}"
    if [ "$now" -ge "$UNTIL" ]; then limit_back 'its reset passed'; return 1; fi
    [ "${LIMIT_SAID%% *}" = "$UNTIL" ] || limit_wall
    [ -n "$held" ] || log "usage limit: holding this chat; its wall was said"
    held=1
    while :; do
      heartbeat
      if ! mine; then log "stop: another chat listens for $dir now"; exit 0; fi
      now="${EPOCHSECONDS:-$(date +%s)}"
      if [ "$now" -ge "$UNTIL" ]; then limit_back 'its reset passed'; return 1; fi
      limit_poll "$now"
      # The chat may have answered meanwhile (its account was switched) or met the limit again: its transcript tells.
      [ "$limit_tp" -nt "$limit_note" ] && break
    done
  done
}
# One poll of the room while the chat is held (job d17d's line, room #1649): as the loop's own, with paused=, the reset as
# an ISO time in UTC (or, when the message gave none, when the hold ends), so the room can say the chat is paused and
# until when; today's room reads only after, chat and pc, so it is a poll like any other there (server/app.mjs /watch).
# What it answers wakes nothing: only its last number is kept, in memory, so the next poll waits for what is newer, and
# the chat's next listener looks afresh at all of it. At the loop's pace, and no faster: a poll the room answered at
# once (news it does not pass on, or no room) waits out 20 s, and none runs past the hold's end ($1: now).
limit_poll() {
  local qs chat='' pcid='' code re keep_sl="$SL" t0=$SECONDS m
  # The chat's name and computer, read as the loop reads them (named-<chat>, pc-<chat>, below).
  [ -f "$DATA/named-$sid" ] && { IFS= read -r chat < "$DATA/named-$sid" || :; }
  case "$chat" in *[!0-9a-f]*) chat='' ;; esac
  [ "${#chat}" -eq 32 ] || chat=''
  [ -f "$DATA/pc-$sid" ] && { IFS= read -r pcid < "$DATA/pc-$sid" || :; }
  case "$pcid" in *[!0-9a-f]*) pcid='' ;; esac
  [ "${#pcid}" -eq 32 ] || pcid=''
  iso_of "${LIMIT_RESET:-$UNTIL}"
  qs="?paused=$ISO"
  [ -n "$LIMIT_AFTER" ] && qs="$qs&after=$LIMIT_AFTER"
  [ -n "$chat" ] && qs="$qs&chat=$chat"
  [ -n "$pcid" ] && qs="$qs&pc=$pcid"
  m=$(( UNTIL - $1 ))
  [ "$m" -le 40 ] || m=40
  # "aisle-rooms/1" as the loop's own polls say it (D121 step 2), or the room would read this held poll as a plugin that
  # hears one room, and the folder's next "listen here" for another room would move it.
  local CURL_SAID ROOM_CODE ROOM_ANSWER     # its own, so the loop's last answer stays as it was
  { CURL_SAID=$(curl -sS -m "$m" -A "aisle-plugin/${VER:-0.0.0} aisle-rooms/1" -w '|%{http_code}' -H @- "$U$qs" 2>/dev/null < "$FOLDER/header"); } 2>/dev/null
  answer_of "$CURL_SAID"
  if [ "$ROOM_CODE" = 200 ]; then
    re='"latest":([0-9]+)'
    [[ $ROOM_ANSWER =~ $re ]] && LIMIT_AFTER="${BASH_REMATCH[1]}"
  fi
  SL="$keep_sl"
  m=$(( 20 - (SECONDS - t0) ))
  [ "$m" -le $(( UNTIL - $1 - (SECONDS - t0) )) ] || m=$(( UNTIL - $1 - (SECONDS - t0) ))
  [ "$m" -le 0 ] || sleep "$m"
}
LIMIT_AFTER=''
limit_held start
# This chat's name in the room (job d23), read from the file the hooks module writes once it names this chat in
# read_chat (hooks/chat-mark-rules.mjs namedFileOf): 32 hex of sha256("aisle-chat:" and the session id), never the
# id. The room then counts news for this chat from what it read itself, so a worker chat's read no longer leaves it
# a wake with nothing to read, nor its own read in its turn. Only from that file: a chat whose reads go unnamed (an
# older module whose listener was handed to this copy, D84, or a tool list from before the room's d23) must not be
# given a place of its own, or its first named read would hold again everything it read meanwhile (the d23
# review's finding 2). Read on every poll, with builtins only, since the module may name the chat at any time.
named_file="$DATA/named-$sid"
# This chat's computer (D124), read from the file the hooks module writes once this chat's posts name the computer
# (hooks/computer-rules.mjs pcFileOf): its 32 hex. Only from that file: a listener that names its computer is never
# woken by a post of its own chat, and that holds only while every post of this chat names it too. Without it, the
# room keeps the rule from before D124 for this listener: no post of its person wakes it. Read on every poll.
pc_file="$DATA/pc-$sid"
computer_note
# Job dh3: the listener's own pid (the one its lock holds), and whether its polls name this computer yet (D124: a
# listener that names none is never woken by its own person's posts, the nameless state D206 counts).
named_pc='names no computer'
if [ -f "$pc_file" ]; then
  IFS= read -r pcid < "$pc_file" || :
  [[ $pcid =~ ^[0-9a-f]{32}$ ]] && named_pc='names computer'
fi
log "start ($event, pid $$, $named_pc) for $dir"
down=''
# The room not answering (job ld1). A /watch with no answer, a status other than 200 or 401, or a 401 whose role check
# finds the room out of reach was retried every 20 s with no word: with AIsle down, a cut network or a 5xx, the chat
# seemed to listen and heard nothing. Now 10 minutes of it wake the chat once, with one line, and the loop keeps trying;
# a shorter gap says nothing. said-down-since-<chat> keeps when the room stopped answering this chat (in seconds, and
# the minute the line names) and when its last poll went unanswered, so the listener started after the wake counts on.
# said-down-<chat> is the once-mark, kept as say_once keeps one, and said only when it could be kept, or every reply
# would wake the chat. Both go at the next 200, so the next outage is said again; their names put them under the
# week-old sweep above. Before the chat was told, two unanswered polls 120 s apart or more (a turn takes 60 s at most)
# start the count again: the computer slept, or no listener ran, so nothing says the room was down meanwhile. Bash's
# own reads and writes, and one date at an outage's start.
down_note="$DATA/said-down-since-$sid"
down_said="$DATA/said-down-$sid"
room_down() {
  local now="${EPOCHSECONDS:-$(date +%s)}" since='' last='' when=''
  [ -f "$down_note" ] && { IFS="$TAB" read -r since last when < "$down_note" || :; }
  case "$since" in ''|*[!0-9]*) since='' ;; esac
  case "$last" in ''|*[!0-9]*) last="$now" ;; esac
  if [ ! -f "$down_said" ] && { [ $(( now - last )) -ge 120 ] || [ "$now" -lt "$last" ]; }; then since=''; fi
  [ -n "$since" ] && [ -n "$when" ] || { since="$now"; when=$(date -u '+%Y-%m-%d %H:%M'); }
  printf '%s%s%s%s%s%s' "$since" "$TAB" "$now" "$TAB" "$when" "$NL" 2>/dev/null > "$down_note"
  [ -f "$down_said" ] && return 0
  [ $(( now - since )) -ge 600 ] || return 0
  : 2>/dev/null > "$down_said" || return 0
  log "wake: the room has not answered since $when UTC"
  # A chat listening moved to says so first, on a line of its own (D186), in this same wake.
  [ -n "$TOOK" ] && echo "$TOOK" >&2
  echo "AIsle: the room$RTQ has not answered since $when UTC. This chat keeps trying, and messages sent meanwhile wake it once the room answers. Tell your user in one line." >&2
  woke_mark; exit 2
}
while true; do
  heartbeat
  chat=''
  [ -f "$named_file" ] && { IFS= read -r chat < "$named_file" || :; }
  case "$chat" in *[!0-9a-f]*) chat='' ;; esac
  [ "${#chat}" -eq 32 ] || chat=''
  qs=''
  [ -n "$after" ] && qs="?after=$after"
  [ -n "$chat" ] && qs="${qs:-?}${qs:+&}chat=$chat"
  # Several rooms (D121 step 2): each one's last-seen number by its index, "1:12,3:40", or "1:,3:" for a first look.
  if [ "$ROOMN" -gt 0 ]; then
    case "$after" in *:*) ;; *) after='' ;; esac
    qs="?after=${after:-$RFIRST}"
    [ -n "$chat" ] && qs="$qs&chat=$chat"
  fi
  [ "$SECONDS" -lt "$notes_due" ] || own_notes
  pcid=''
  [ -f "$pc_file" ] && { IFS= read -r pcid < "$pc_file" || :; }
  case "$pcid" in *[!0-9a-f]*) pcid='' ;; esac
  [ "${#pcid}" -eq 32 ] || pcid=''
  [ -n "$pcid" ] && qs="${qs:-?}${qs:+&}pc=$pcid"
  # "aisle-rooms/1": this plugin hears several rooms (D121 step 2), so "listen here" for another room adds it rather
  # than moving the folder. In the User-Agent, beside the version, so a one-room poll's request is as before.
  { CURL_SAID=$(curl -sS -m 40 -A "aisle-plugin/${VER:-0.0.0} aisle-rooms/1" -w '|%{http_code}' -H @- "$U$qs" 2>/dev/null < "$FOLDER/header"); } 2>/dev/null
  answer_of "$CURL_SAID"
  code="$ROOM_CODE"
  # The person may have picked another chat meanwhile. Then this one stops, and says nothing.
  if ! mine; then log "stop: another chat listens for $dir now"; exit 0; fi
  room_now
  if [ "$RNOW" != "$aroom" ]; then moved; continue; fi
  if [ "$code" = "401" ]; then
    # The credential is gone, or the room listens through another folder now: the room tells which.
    role_of
    case "$ROOM_ROLE" in
      reporter) reporter ;;
      refused|old) lost ;;
      dropped) dropped_here ;;
      listener) sleep 2; continue ;;
      *) room_down; sleep 20; continue ;;
    esac
  fi
  # A 200 that is not the room's own answer, whole: an empty one, a page of a web filter or a proxy, an answer cut short.
  # Read as an answer with no news it was asked again at once, several times a second for as long as it lasted, with no word
  # to anyone, and a folder that listens to several rooms took it for an older server's and forgot all of them but one, for
  # good (mission bugs, 2026-12-23). So it is an answer that did not come, as a 502 is. The room's are JSON: {"latest":N,...}, or {"rooms":[...]} for several, and
  # whatever a later server writes behind the list is no cut.
  if [ "$code" = "200" ]; then
    SL="$ROOM_ANSWER"
    case "$SL" in
      '{"rooms":['*']}'|'{"rooms":['*'],"'*'}') ;;
      *'"rooms":['*) code="200, cut short" ;;
      '{'*'"latest":'[0-9]*'}') ;;
      *) code="200, but not the room's answer" ;;
    esac
  fi
  if [ "$code" != "200" ]; then
    [ -z "$down" ] && log "room unreachable (HTTP ${code:-none}); retrying quietly"
    down=1
    room_down
    sleep 20
    continue
  fi
  [ -n "$down" ] && log "reachable again"
  down=''
  # A good answer ends the outage (job ld1): the next one is counted, and said, afresh.
  if [ -f "$down_note" ] || [ -f "$down_said" ]; then rm -f "$down_note" "$down_said"; fi
  # Several rooms (D121 step 2): every room's numbers, and a wake that names each room with news.
  if [ "$ROOMN" -gt 0 ]; then
    SL="$ROOM_ANSWER"
    # A chat at its usage limit is told the wall, not this answer (job d17b), as for one room.
    limit_held
    first=''
    [ -z "$after" ] && first=1
    several_answer || { moved; continue; }
    # A chat listening moved to says so first, on a line of its own (D186), in this same wake; or alone on a first look.
    if [ -n "$WAKE" ]; then [ -n "$TOOK" ] && echo "$TOOK" >&2; echo "$WAKE" >&2; woke_mark; exit 2; fi
    if [ -n "$first" ] && [ -n "$TOOK" ]; then log "wake: told this chat that listening moved to it"; echo "$TOOK" >&2; woke_mark; exit 2; fi
    plan_check "${EPOCHSECONDS:-$(date +%s)}"
    if [ -n "$PW" ]; then echo "$PW" >&2; woke_mark; exit 2; fi
    continue
  fi
  # The answer's three numbers, read by bash alone (D121 step 1): three $(grep | cut) were six of a poll's eight
  # programs, and about 200 of a wake's 208 ms in Git Bash (research/d15-multi-room/measure.md).
  SL="$ROOM_ANSWER"
  latest='' new='' unread='' capped=''
  re='"latest":([0-9]+)'; [[ $SL =~ $re ]] && latest="${BASH_REMATCH[1]}"
  re='"new":([0-9]+)'; [[ $SL =~ $re ]] && new="${BASH_REMATCH[1]}"
  re='"unread":([0-9]+)'; [[ $SL =~ $re ]] && unread="${BASH_REMATCH[1]}"
  re='"capped":([0-9]+)'; [[ $SL =~ $re ]] && capped="${BASH_REMATCH[1]}"
  # A chat at its usage limit is told the wall, not this answer (job d17b): limit_held, above, once its transcript changed.
  limit_held
  # A worker's ask for work that nobody in the room answered for 10 minutes (D130): the room sends its number once,
  # to one listening chat of the room's owner, and only to a plugin that names 0.3.28 or newer. It wakes the chat
  # before anything else the answer says; the chat reads the room, so its place moves past what is there now.
  ask=''
  re='"ask":([0-9]+)'; [[ $SL =~ $re ]] && ask="${BASH_REMATCH[1]}"
  if [ -n "$ask" ]; then
    keep_after "${latest:-${after:-0}}" || { moved; continue; }
    # Or a Blocked: line nothing ended for 30 minutes (D191's nudge, job wk2b), when the room names it in "block":
    # "<machine> blocked on <target>" or "<machine> blocked until <time>", and "elsewhere":1 when the wait is in another
    # room of the sign-in (this room's read_chat then says which). The target is a worker's text: kept as clean_title
    # keeps a title, but cut alone at 64, the server's TARGET_MAX, and the cut marked as the server marks its own (job
    # wk2c). A "block" (or "elsewhere") it cannot read is still a wait, said in neutral words, never as an ask for work;
    # with neither, the ask's words as before. "30 minutes or more": a chat in a turn, or the fallback, hears it later.
    # Its backslash from awk, as account_of_answer's.
    blk='' wait=''
    if [[ $SL == *'"block":'* || $SL == *'"elsewhere":1'* ]]; then
      wait=1
      bs=$(awk 'BEGIN { printf "%c", 92 }')
      re='"block":"([a-z0-9][a-z0-9._-]{0,31}) blocked (on|until) (([^"'"$bs"']|['"$bs"'].)+)"'
      if [[ $SL =~ $re ]]; then
        who="${BASH_REMATCH[1]}" how="${BASH_REMATCH[2]}" tgt="${BASH_REMATCH[3]}"
        clean_title "$tgt" 64
        [ -n "$CTCUT" ] && { clean_title "$tgt" 63; CT="$CT…"; }
        [ -n "$CT" ] && blk="$how $CT"
      fi
    fi
    if [ -n "$blk" ]; then log "wake: the wait at #$ask ($who blocked $blk) has not ended for 30 minutes or more"
    elif [ -n "$wait" ]; then log "wake: the wait at #$ask has not ended for 30 minutes or more"
    else log "wake: a worker's ask #$ask has had no answer for 10 minutes"; fi
    # A chat listening moved to says so first, on a line of its own (D186), in this same wake.
    [ -n "$TOOK" ] && echo "$TOOK" >&2
    if [ -n "$wait" ]; then
      what='a worker has been blocked'
      [ -n "$blk" ] && what="$who has been blocked $blk"
      where="in the room$RTQ${RID:+ (room id $RID)}" next="Call read_chat${RID:+ with that id as the room}, and see"
      [[ $SL == *'"elsewhere":1'* ]] && where='in another room of your sign-in, where no chat of yours listens' next="Call read_chat${RID:+ with room id $RID as the room, the room$RTQ this chat listens to}: it says which room. Then see"
      echo "AIsle: $what for 30 minutes or more at #$ask $where, and nothing has ended it. $next whether you can unblock it. Tell your user in one line." >&2
    elif [ -n "$RID" ]; then
      echo "AIsle: a worker asked for work at #$ask in the room$RTQ (room id $RID) and nobody has answered for 10 minutes. Call read_chat with that id as the room, then answer it in the room: a job for it, or one line saying there is none yet. Tell your user in one line." >&2
    else
      echo "AIsle: a worker asked for work at #$ask in the room and nobody has answered for 10 minutes. Call read_chat, then answer it in the room: a job for it, or one line saying there is none yet. Tell your user in one line." >&2
    fi
    woke_mark; exit 2
  fi
  # A wake names the room by the title and id "Listening is on" gave (room_line), and asks for the id back, as a
  # sign-in with several rooms needs one on every call; a folder with no room kept wakes as before.
  if [ -z "$after" ]; then
    # The first look in this chat: remember where the room is, and mention once what is waiting.
    after="${latest:-0}"
    keep_after "$after" || { moved; continue; }
    if [ "${unread:-0}" -gt 0 ]; then
      log "wake: $unread unread at the start"
      # A chat listening moved to says so first, on a line of its own (D186), in this same wake.
      [ -n "$TOOK" ] && echo "$TOOK" >&2
      if [ -n "$RID" ]; then
        echo "AIsle: $unread message(s) in the room$RTQ (room id $RID) you have not read yet. Call read_chat with that id as the room when it is relevant to your user." >&2
      else
        echo "AIsle: $unread message(s) in the room you have not read yet. Call read_chat when it is relevant to your user." >&2
      fi
      woke_mark; exit 2
    fi
    # Or alone, when nothing is unread.
    if [ -n "$TOOK" ]; then log "wake: told this chat that listening moved to it"; echo "$TOOK" >&2; woke_mark; exit 2; fi
    continue
  fi
  if [ "${new:-0}" -gt 0 ]; then
    keep_after "${latest:-$after}" || { moved; continue; }
    log "wake: $new new"
    if [ -n "$RID" ]; then
      echo "AIsle: $new new message(s) from someone else in the room$RTQ (room id $RID). Call read_chat with that id as the room to read them, and tell your user if it matters to them." >&2
    else
      echo "AIsle: $new new message(s) from someone else in the room. Call read_chat to read them, and tell your user if it matters to them." >&2
    fi
    woke_mark; exit 2
  fi
  # The person's own other computers woke this chat 48 times since a person last wrote in the room, or 48 today (D124,
  # D119's caps): the room tells it once, and their posts wait in the room for the chat's own reads. Job dh3 (D206 (5)):
  # it names no check that does not run; the chat reads the room at the end of each reply until a person writes or the
  # day's count starts again at 00:00 UTC.
  if [ -n "$capped" ]; then
    keep_after "${latest:-$after}" || { moved; continue; }
    log "wake: told that your other computers' wakes stop until a person writes"
    if [ -n "$RID" ]; then
      echo "AIsle: your assistants on your other computers have woken this chat 48 times since a person last wrote in the room$RTQ (room id $RID), or 48 times today, so their posts no longer wake it until both counts are under 48 again: a person writing there clears the first, 00:00 UTC the second. Call read_chat with that id as the room to read what is new, and until then read the room that way at the end of each reply. Tell your user in one line that until then, those posts wait in the room for this chat's own reads." >&2
    else
      echo "AIsle: your assistants on your other computers have woken this chat 48 times since a person last wrote in the room, or 48 times today, so their posts no longer wake it until both counts are under 48 again: a person writing there clears the first, 00:00 UTC the second. Call read_chat to read what is new, and until then read the room at the end of each reply. Tell your user in one line that until then, those posts wait in the room for this chat's own reads." >&2
    fi
    woke_mark; exit 2
  fi
  if [ -n "$latest" ] && [ "$latest" != "$after" ]; then after="$latest"; keep_after "$after" || { moved; continue; }; fi
  # The plan's keeper (job s21): the ref's plan changed and stayed so, and the room still holds the one before.
  plan_check "${EPOCHSECONDS:-$(date +%s)}"
  if [ -n "$PW" ]; then echo "$PW" >&2; woke_mark; exit 2; fi
done
