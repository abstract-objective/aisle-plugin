#!/usr/bin/env bash
# AIsle plugin for Claude Code: the project's goal first, in every chat, with a room or with none (D203, job gf2).
# Claude Code runs it for two hooks, and it tells them apart by the event name in the hook's input:
#
#   SessionStart (every source: startup, resume, clear, compact)
#       the chat's first context: the first goal line of <folder>/aisle/GOAL.md, quoted as data, or one line that
#       says none is written yet
#   PreToolUse, an edit (Edit, Write, MultiEdit, NotebookEdit)
#       the goal again before the edit, at most once every 30 minutes per chat (its session_id)
#
# <folder> is the git top level of the hook's cwd, else the cwd. A folder with no aisle/ gets nothing. This runs
# before every edit in every project on the computer, so until it finds an aisle/ folder at or above the cwd it
# uses bash's own commands only (in Git Bash every program started costs 50 to 200 ms: listen.sh's header).
#
# The goal is engine goalLine's (engine/aisle/plan.mjs): the first line that is not blank, a heading, a fence, a
# quote, a comment or "---", with its list mark and emphasis dropped and its blanks made single spaces. It is cut at
# PROJECT_GOAL_MOST, 200 UTF-16 units, as the engine cuts (plan.mjs cutTo: 199 of them, then "…"), and quoted as
# the engine's said() quotes what a member wrote: JSON, with the C1 controls, the bidi marks, U+2028 and U+2029 as
# \uXXXX, so no goal reads as this hook's own words or breaks a line. test/gf2-plugin-goal.test.mjs holds this copy
# to the engine on ten GOAL.md files.
#
# It never fails a call: every error ends in exit 0 with nothing said, and it is done well inside a second. It
# keeps one note, in listen.sh's data folder and apart from listen.sh's own: the time it last said the goal before
# an edit, ${CLAUDE_PLUGIN_DATA:-$HOME/.aisle-plugin}/goal-said/<session_id>. AISLE_GOAL_NOW, in seconds, stands in
# for the clock in the tests. Sourced (". goal.sh"), it only defines its functions, which the test calls one by one.

# Bytes, whatever this computer's locale: lengths are counted here as JavaScript counts them, in UTF-16 units.
LC_ALL=C
export LC_ALL
DATA="${CLAUDE_PLUGIN_DATA:-$HOME/.aisle-plugin}"
GOAL_MOST=200      # PROJECT_GOAL_MOST (engine/aisle/plan.mjs), the chain packet's goal cap
SAY_EVERY=1800     # seconds between two before-edit lines in one chat
BS='\'
Q='"'
SL='/'
MARK='^([-*+]|[0-9]+[.)]) (.*)$'

# $1 -> WS: every character JavaScript's \s takes made a blank, each run of blanks one blank, none at either end.
ws() {
  local s=$1
  s=${s//[$'\t\v\f\r']/ }
  if [[ $s == *[$'\x80'-$'\xff']* ]]; then
    s=${s//$'\xc2\xa0'/ }                    # U+00A0
    s=${s//$'\xe1\x9a\x80'/ }                # U+1680
    s=${s//$'\xe2\x80'[$'\x80'-$'\x8a']/ }   # U+2000 to U+200A
    s=${s//$'\xe2\x80'[$'\xa8\xa9\xaf']/ }   # U+2028, U+2029, U+202F
    s=${s//$'\xe2\x81\x9f'/ }                # U+205F
    s=${s//$'\xe3\x80\x80'/ }                # U+3000
    s=${s//$'\xef\xbb\xbf'/ }                # U+FEFF, the mark of byte order too
  fi
  while [[ $s == *'  '* ]]; do s=${s//'  '/ }; done
  s=${s# }
  WS=${s% }
}

# $1 -> U: its length in UTF-16 units. A byte that does not continue a character counts one, and the first byte of
# a character of four bytes one more.
units() {
  if [[ $1 != *[$'\x80'-$'\xff']* ]]; then U=${#1}; return; fi
  local c=${1//[!$'\x80'-$'\xbf']/} f=${1//[!$'\xf0'-$'\xf7']/}
  U=$(( ${#1} - ${#c} + ${#f} ))
}

# $1 cut to $2 UTF-16 units, its blank end off: CUT. A cut inside a character of four bytes keeps its first UTF-16
# half, as JavaScript's slice does; HALF is that half in hex, for said() to write as \uXXXX.
cut_to() {
  local s=$1 max=$2 i=0 u=0 n=${#1} w k b0 b1 b2 cp
  HALF=''
  while (( i < n )); do
    case ${s:i:1} in
      [$'\xf0'-$'\xf7']) w=4 k=2 ;;
      [$'\xe0'-$'\xef']) w=3 k=1 ;;
      [$'\xc0'-$'\xdf']) w=2 k=1 ;;
      *) w=1 k=1 ;;
    esac
    if (( u + k > max )); then
      if (( k == 2 && u < max )); then
        printf -v b0 '%d' "'${s:i:1}"
        printf -v b1 '%d' "'${s:i+1:1}"
        printf -v b2 '%d' "'${s:i+2:1}"
        cp=$(( ((b0 & 7) << 18 | (b1 & 63) << 12 | (b2 & 63) << 6) - 65536 ))
        printf -v HALF '%04x' $(( 55296 + (cp >> 10) ))
      fi
      break
    fi
    u=$((u + k)) i=$((i + w))
  done
  CUT=${s:0:i}
  [ -n "$HALF" ] || CUT=${CUT% }
}

# $1 -> ESC: the body of its JSON string, as JSON.stringify writes it and said() (plan.mjs, UNSAID) then escapes:
# the C1 controls, U+200E, U+200F, U+2028, U+2029, U+202A to U+202E and U+2066 to U+2069 as \uXXXX.
esc() {
  local s=$1 k ch c3 oct hex
  s=${s//"$BS"/"$BS$BS"}
  s=${s//"$Q"/"$BS$Q"}
  if [[ $s == *[$'\x01'-$'\x1f']* ]]; then
    s=${s//$'\b'/"$BS"b}
    s=${s//$'\t'/"$BS"t}
    s=${s//$'\n'/"$BS"n}
    s=${s//$'\f'/"$BS"f}
    s=${s//$'\r'/"$BS"r}
    for (( k = 1; k < 32; k++ )); do
      printf -v oct '%o' "$k"
      printf -v ch '%b' "$BS"0"$oct"
      [[ $s == *"$ch"* ]] || continue
      printf -v hex '%04x' "$k"
      s=${s//"$ch"/"$BS"u$hex}
    done
  fi
  if [[ $s == *$'\xc2'[$'\x80'-$'\x9f']* ]]; then
    for (( k = 128; k < 160; k++ )); do
      printf -v oct '%o' "$k"
      printf -v ch '%b' "$BS"0"$oct"
      [[ $s == *$'\xc2'"$ch"* ]] || continue
      printf -v hex '%04x' "$k"
      s=${s//$'\xc2'"$ch"/"$BS"u$hex}
    done
  fi
  if [[ $s == *$'\xe2\x80'[$'\x8e\x8f\xa8'-$'\xae']* || $s == *$'\xe2\x81'[$'\xa6'-$'\xa9']* ]]; then
    for k in 80:8e:200e 80:8f:200f 80:a8:2028 80:a9:2029 80:aa:202a 80:ab:202b 80:ac:202c 80:ad:202d 80:ae:202e \
      81:a6:2066 81:a7:2067 81:a8:2068 81:a9:2069; do
      printf -v oct '%o' $(( 16#${k:0:2} ))
      printf -v ch '%b' "$BS"0"$oct"
      printf -v oct '%o' $(( 16#${k:3:2} ))
      printf -v c3 '%b' "$BS"0"$oct"
      s=${s//$'\xe2'"$ch$c3"/"$BS"u${k:6}}
    done
  fi
  ESC=$s
}

# $1 -> SAID: quoted as the engine's said() quotes what a member wrote.
said() { esc "$1"; SAID=$Q$ESC$Q; }

# A GOAL.md file -> GOAL, its goal ('' when it has none) cut to PROJECT_GOAL_MOST; GLEN, the goal's length in UTF-16
# units before the cut; GOVER, set when the goal's line goes on past what was read; QGOAL, GOAL quoted as said()
# quotes it. Only the file's first 32,768 bytes are read, so a GOAL.md of any size is read well inside a second:
# its goal is its first line.
goal_of() {
  GOAL='' GLEN=0 QGOAL='' GOVER=''
  [ -f "$1" ] || return 0
  local text='' raw l m k most=32768 i=0 n lines
  IFS= read -r -d '' -n "$most" text < "$1"
  # Its lines, the empty ones left out, by bash alone (listen.sh's lines_of).
  local IFS=$'\n'
  set -f
  lines=($text)
  set +f
  IFS=$' \t\n'
  n=${#lines[@]}
  while [ "$i" -lt "$n" ]; do
    raw=${lines[i]}
    i=$((i + 1))
    # A line that starts with a mark the engine skips is skipped before its blanks are looked at.
    case $raw in $'\r'|'#'*|'```'*|'~~~'*|'>'*|'<!--'*|'---'*) continue ;; esac
    ws "$raw"
    l=$WS
    case $l in ''|'#'*|'```'*|'~~~'*|'>'*|'<!--'*|'---'*) continue ;; esac
    [ ${#text} -lt "$most" ] || [ "$i" -lt "$n" ] || GOVER=1
    [[ $l =~ $MARK ]] && l=${BASH_REMATCH[2]}
    # "**", "__" and "`" off in one pass, as the engine's one replace takes them: each pair of stars becomes a mark
    # first, so taking out the underscores never joins two that the stars stood between.
    m=''
    for (( k = 1; k < 32; k++ )); do
      printf -v m '%b' "$BS"0"$(( k / 8 ))$(( k % 8 ))"
      [[ $l == *"$m"* ]] || break
    done
    l=${l//'**'/"$m"}
    l=${l//__/}
    l=${l//'`'/}
    l=${l//"$m"/}
    ws "$l"
    GOAL=$WS
    units "$GOAL"
    GLEN=$U
    if (( GLEN > GOAL_MOST )); then
      cut_to "$GOAL" $((GOAL_MOST - 1))
      GOAL=$CUT
      esc "$GOAL"
      [ -n "$HALF" ] && ESC=$ESC$BS"u$HALF"
      QGOAL=$Q$ESC$'\xe2\x80\xa6'$Q
      GOAL=$GOAL$'\xe2\x80\xa6'
    else
      said "$GOAL"
      QGOAL=$SAID
    fi
    return 0
  done
}

# A number with commas, as the engine writes counts: C.
commas() {
  local n=$1 out=''
  while [ ${#n} -gt 3 ]; do out=,${n:${#n}-3}$out; n=${n:0:${#n}-3}; done
  C=$n$out
}

# The hook's input, its folder, and what it says. Every way out is exit 0.
main() {
  local input='' re ev sid now last stamp cwd p found='' top dir text
  IFS= read -r -d '' input
  re='"hook_event_name"[[:space:]]*:[[:space:]]*"([A-Za-z]*)"'
  [[ $input =~ $re ]] || return 0
  ev=${BASH_REMATCH[1]}
  case $ev in SessionStart|PreToolUse) ;; *) return 0 ;; esac
  sid=''
  re='"session_id"[[:space:]]*:[[:space:]]*"([^"]*)"'
  [[ $input =~ $re ]] && sid=${BASH_REMATCH[1]//[!A-Za-z0-9_-]/}
  [ -n "$sid" ] || sid=unknown
  now=${AISLE_GOAL_NOW:-${EPOCHSECONDS:-}}
  case $now in ''|*[!0-9]*) now=$(date +%s) ;; esac
  stamp=$DATA/goal-said/$sid
  # Said before an edit less than 30 minutes ago in this chat: quiet, before anything else is read.
  if [ "$ev" = PreToolUse ] && [ -f "$stamp" ]; then
    last=''
    read -r last < "$stamp"
    case $last in ''|*[!0-9]*) ;; *) (( now >= last && now - last < SAY_EVERY )) && return 0 ;; esac
  fi

  # The cwd, its JSON escapes undone; a Windows path as Git Bash reads it.
  cwd=''
  re='"cwd"[[:space:]]*:[[:space:]]*"(([^"\]|\\.)*)"'
  [[ $input =~ $re ]] && cwd=${BASH_REMATCH[1]}
  if [[ $cwd == *"$BS"* ]]; then
    cwd=${cwd//"$BS$BS"/$'\x01'}
    cwd=${cwd//"$BS$Q"/$Q}
    cwd=${cwd//"$BS$SL"/$SL}
    cwd=${cwd//$'\x01'/"$BS"}
    case $cwd in [A-Za-z]:*|"$BS$BS"*) cwd=${cwd//"$BS"/$SL} ;; esac
  fi
  [ -n "$cwd" ] || cwd=$PWD

  # No aisle/ at or above the cwd: neither the top level nor the cwd has one, so nothing to say, and no program
  # was started to learn it.
  p=$cwd
  while [ "$p" != "${p%/}" ]; do p=${p%/}; done
  while :; do
    if [ -d "$p/aisle" ]; then found=1; break; fi
    case $p in */*) p=${p%/*} ;; *) break ;; esac
  done
  [ -n "$found" ] || return 0
  top=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) || top=''
  dir=${top:-$cwd}
  [ -d "$dir/aisle" ] || return 0

  goal_of "$dir/aisle/GOAL.md"
  if [ "$ev" = SessionStart ]; then
    if [ -z "$GOAL" ]; then
      text="AIsle: this project has no goal written yet (aisle/GOAL.md line 1). Write it there from what your user has already said, or ask once in one line, and keep working meanwhile."
    else
      text="AIsle: this project's goal (aisle/GOAL.md line 1): $QGOAL. Every step serves it."
      [ -e "$dir/aisle/ROOM" ] && text="$text In its room, whoami's first line is the room's goal."
      if (( GLEN > GOAL_MOST )); then
        commas "$GLEN"
        text="$text It is ${GOVER:+over }$C characters; shorten aisle/GOAL.md line 1 to $GOAL_MOST at most."
      fi
    fi
  else
    [ -n "$GOAL" ] || return 0
    # Said only once the time is kept, so a data folder that cannot be written never makes it say this every edit.
    [ -d "$DATA/goal-said" ] || mkdir -p "$DATA/goal-said" 2>/dev/null || return 0
    echo "$now" 2>/dev/null > "$stamp" || return 0
    text="AIsle goal (aisle/GOAL.md line 1): $QGOAL. This edit should serve it."
  fi
  esc "$text"
  printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}' "$ev" "$ESC"
}

# Sourced, as the test does, it stops here with its functions defined.
[ "${BASH_SOURCE[0]}" = "$0" ] || return 0 2>/dev/null
main 2>/dev/null
exit 0
