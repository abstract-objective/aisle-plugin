#!/usr/bin/env bash
# AIsle plugin for Claude Code: the project's goal first, in every chat, with a room or with none (D203, job gf2).
# Claude Code runs it for two hooks, and it tells them apart by the event name in the hook's input:
#
#   SessionStart (every source: startup, resume, clear, compact)
#       the chat's first context: the first goal line of <folder>/aisle/GOAL.md, quoted as data, or one line that
#       says none is written yet; and, where <folder>/aisle/ROOM names the project's room, which one that is (room_of)
#       and, in a folder with no server behind it (git names no remote), where its plan is, which job of it is next and
#       that a commit needs a name first (plan_of, job sp4)
#   PreToolUse, an edit (Edit, Write, MultiEdit, NotebookEdit)
#       the goal again before the edit, at most once every 30 minutes per chat (its session_id)
#
# A chat with a person in it that begins in a folder with no program yet (empty, or only papers and pictures) hears one line
# instead: a wish for something new has its own skill, new-project (job np0; no_program); and, where Git has no name, how the
# first commit gets one (job sp4; nameless). Not a chat that goes on (resume,
# compact), nor a run that nobody answers (claude -p, the SDK).
#
# <folder> is the git top level of the hook's cwd, else the cwd. Any other folder with no aisle/ gets nothing, nor does one whose
# aisle/ is no project's (none of GOAL.md, PLAN.md and ROOM in it: ~/AIsle, which holds rooms' folders). This runs
# before every edit in every project on the computer, so until it finds a project's aisle/ folder at or above the cwd it
# uses bash's own commands only (in Git Bash every program started costs 50 to 200 ms: listen.sh's header).
#
# The goal is engine goalLine's (engine/aisle/plan.mjs): the first line that is not blank, a heading, a fence, a
# quote, a comment or "---", with its list mark and emphasis dropped and its blanks made single spaces. It is cut at
# PROJECT_GOAL_MOST, 200 UTF-16 units, as the engine cuts (plan.mjs cutTo: 199 of them, then "…"), and quoted as
# the engine's said() quotes what a member wrote: JSON, with the C1 controls, the bidi marks, U+2028 and U+2029 as
# \uXXXX, so no goal reads as this hook's own words or breaks a line. test/gf2-plugin-goal.test.mjs holds this copy
# to the engine on ten GOAL.md files. GOAL.md is read 32 KB at a time until its goal is decided, wherever its goal
# line is (goal_of). A line over 4,096 bytes is taken 4,096 bytes at a time (long_of, jobs gf2e and gf2g), each
# window's goal joined to the ones before it, until more than 200 UTF-16 units are held: the goal said is the whole
# line's, its count, the units held, says "at least", and the time grows with what was taken, not with the line.
# Reading stops at 256 KB, or at 32,768 lines (one not skipped at its first byte counting two): a GOAL.md whose goal
# is not decided by then (none that is real: its goal is its first line) gets nothing said, never a goal or a "none"
# that could be false.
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
LINE_MOST=4096     # bytes of a long line taken at a time (long_of), far more than GOAL_MOST needs
READ_BLOCK=32768   # bytes of GOAL.md read at a time
PAPERS_MOST=60     # names in a folder that may still be a new project's (no_program)
READ_MOST=262144   # bytes of GOAL.md read at most, and LINES_MOST its lines looked at: past them nothing is said
LINES_MOST=32768
SAY_EVERY=1800     # seconds between two before-edit lines in one chat
BS='\'
Q='"'
SL='/'
MARK='^([-*+]|[0-9]+[.)]) (.*)$'
LEAD=$'^[ \t\r\v\f]+'
ROOM_ID='^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
NO_NAME=" Before a commit: where git config user.name or user.email prints nothing here, set what is missing in this folder only, git config user.name \"<their first name>\", git config user.email \"noreply@localhost\", never --global and never their own address."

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

# $1 -> EM: "**", "__" and "`" off in one pass, as the engine's one replace takes them: each pair of stars becomes a
# mark first, so taking out the underscores never joins two that the stars stood between.
emph() {
  local l=$1 m='' k
  if [[ $l == *_* ]]; then
    for (( k = 1; k < 32; k++ )); do
      printf -v m '%b' "$BS"0"$(( k / 8 ))$(( k % 8 ))"
      [[ $l == *"$m"* ]] || break
    done
    l=${l//'**'/"$m"}
    l=${l//__/}
    l=${l//'`'/}
    l=${l//"$m"/}
  elif [[ $l == *[\*\`]* ]]; then
    # No "_": the stars' pairs can be taken out at once.
    l=${l//'**'/}
    l=${l//'`'/}
  fi
  EM=$l
}

# $1, a goal line with its blanks made single (ws) -> GOAL, its goal: its list mark and emphasis off, its blanks made
# single again; GLEN, its length in UTF-16 units.
goal_in() {
  local l=$1
  [[ $l =~ $MARK ]] && l=${BASH_REMATCH[2]}
  emph "$l"
  ws "$EM"
  GOAL=$WS
  units "$GOAL"
  GLEN=$U
}

# GOAL and GLEN -> GOAL cut to PROJECT_GOAL_MOST as the engine cuts it, and QGOAL, it quoted as said() quotes it.
goal_said() {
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
}

# $2 in $1 is where a blank of any kind begins (JavaScript's \s: the characters ws makes a blank).
blank_at() {
  case ${1:$2:3} in
    [$' \t\r\v\f']*|$'\xc2\xa0'*|$'\xe1\x9a\x80'|$'\xe2\x80'[$'\x80'-$'\x8a\xa8\xa9\xaf']|$'\xe2\x81\x9f'|$'\xe3\x80\x80'|$'\xef\xbb\xbf') return 0 ;;
  esac
  return 1
}

# $1 begins with a blank of any kind.
lead_blank() {
  case $1 in
    [$' \t\r\v\f']*|$'\xc2\xa0'*|$'\xe1\x9a\x80'*|$'\xe2\x80'[$'\x80'-$'\x8a\xa8\xa9\xaf']*|$'\xe2\x81\x9f'*|$'\xe3\x80\x80'*|$'\xef\xbb\xbf'*) return 0 ;;
  esac
  return 1
}

# $1 ends with a blank of any kind.
trail_blank() {
  case $1 in
    *[$' \t\r\v\f']|*$'\xc2\xa0'|*$'\xe1\x9a\x80'|*$'\xe2\x80'[$'\x80'-$'\x8a\xa8\xa9\xaf']|*$'\xe2\x81\x9f'|*$'\xe3\x80\x80'|*$'\xef\xbb\xbf') return 0 ;;
  esac
  return 1
}

# $1, a window's bytes and the few after them, cut to at most $2 bytes, ended where a character starts when a byte of
# $1 follows: C, its length.
win_end() {
  local k=0
  C=$2
  while (( k < 3 && C < ${#1} )) && [[ ${1:C:1} == [$'\x80'-$'\xbf'] ]]; do C=$((C - 1)) k=$((k + 1)); done
}

# A line over LINE_MOST bytes, or the start read of one that goes on ($2 empty: more of it may follow) -> its goal,
# taken a window of at most LINE_MOST bytes at a time (jobs gf2e and gf2g). bash's replacements take a time that grows
# with the square of what they are given (on an older Git Bash a line of 32 KB took 3.3 s), and even a look at one
# byte of a long string costs a pass over it (1 ms at 256 KB on Git Bash), so each window is taken from the line once,
# no function is given more than a window, and the time grows with the windows taken, not with the line. Its blanks
# in front are passed a window at a time; a mark the engine skips, or its list mark, is looked for on its own bytes
# after them; then each window ends where a character starts and never between the two characters of a "**" or "__"
# (one byte earlier when the run of "*" or "_" it would cut has an odd count before the cut, or one byte later when
# that run is the window's one byte, the goal's first: job gf2h), so the window's goal is the line's goal there, and
# it is joined to the ones before with one blank where either side has one. Once more than GOAL_MOST units are held
# they begin the whole line's goal, so its cut is the whole line's, and the line's count is at least the units held
# (GOVER). Status 0: decided (GOAL, cut to PROJECT_GOAL_MOST and '' when the line's goal is empty, GLEN, GOVER,
# QGOAL); 1: a line the engine skips; 2: what was read does not decide it (a start read, never a whole line).
long_of() {
  local l=$1 whole=$2 n=${#1} end o=0 c p t w x r lo hi mid xs mark nb A='' alen=0 gap=''
  end=$n
  # The last bytes read of a line that goes on wait for the rest: a character or a mark may go on past them.
  [ -n "$whole" ] || end=$((n - 8))
  # Its first character that is not a blank: windows of blanks alone are passed.
  while :; do
    (( o < end )) || { [ -n "$whole" ] && return 1; return 2; }
    t=${l:o:LINE_MOST + 4}
    win_end "$t" $(( end - o < LINE_MOST ? end - o : LINE_MOST ))
    (( C > 0 )) || return 2
    w=${t:0:C}
    c=$((o + C))
    if [[ $w == *[!$' \t\r\v\f']* ]]; then
      ws "$w"
      [ -z "$WS" ] || break
    fi
    o=$c
  done
  # The blanks in front of it in that window: a run of ASCII blanks, or one other blank, at a time.
  while :; do
    case $w in
      [$' \t\r\v\f']*) [[ $w =~ $LEAD ]]; w=${w:${#BASH_REMATCH[0]}} ;;
      $'\xc2\xa0'*) w=${w:2} ;;
      $'\xe1\x9a\x80'*|$'\xe2\x80'[$'\x80'-$'\x8a\xa8\xa9\xaf']*|$'\xe2\x81\x9f'*|$'\xe3\x80\x80'*|$'\xef\xbb\xbf'*) w=${w:3} ;;
      *) break ;;
    esac
  done
  p=$((c - ${#w}))
  t=${l:p:LINE_MOST + 4}
  case $t in '#'*|'```'*|'~~~'*|'>'*|'<!--'*|'---'*) return 1 ;; esac
  # Its list mark, "-", "*" or "+", or digits and "." or ")", then a blank: its goal begins after it, unless
  # nothing but blanks follows (the engine looks for the mark in the line its blanks at the end are off).
  o=$p
  case $t in
    [-*+]*) blank_at "$t" 1 && o=$((p + 1)) ;;
    [0-9]*)
      r=$p
      while :; do
        x=0
        [[ $t =~ ^[0-9]+ ]] && x=${#BASH_REMATCH[0]}
        r=$((r + x))
        (( x == ${#t} && r < n )) || break
        t=${l:r:LINE_MOST + 4}
      done
      (( r < end )) || [ -n "$whole" ] || return 2
      t=${l:r:4}
      case $t in '.'*|')'*) blank_at "$t" 1 && o=$((r + 1)) ;; esac ;;
  esac
  mark=${l:p:o-p} nb=''
  [ -n "$mark" ] || nb=1
  # Its goal, a window at a time: the first ends where the window its first character is in ends.
  while (( o < end )); do
    t=${l:o:LINE_MOST + 4}
    if (( o < c )); then C=$((c - o)) c=0; else win_end "$t" $(( end - o < LINE_MOST ? end - o : LINE_MOST )); fi
    x=${t:C-1:1}
    if (( C < ${#t} )) && [[ ( $x == '*' || $x == _ ) && ${t:C:1} == "$x" ]]; then
      # The run of x before the window's end, its length found by halves against a run as long.
      xs=$x
      while (( ${#xs} < C )); do xs=$xs$xs; done
      lo=1 hi=$C
      while (( lo < hi )); do
        mid=$(( (lo + hi + 1) / 2 ))
        if [[ ${t:C-mid:mid} == "${xs:0:mid}" ]]; then lo=$mid; else hi=$((mid - 1)); fi
      done
      # An odd run ends a byte earlier, or, when the window holds only the pair's first character, a byte later.
      if (( lo % 2 )); then if (( C > 1 )); then C=$((C - 1)); else C=$((C + 1)); fi; fi
    fi
    (( C > 0 )) || return 2
    w=${t:0:C}
    o=$((o + C))
    if [ -z "$nb" ] && [[ $w == *[!$' \t\r\v\f']* ]]; then
      ws "$w"
      [ -z "$WS" ] || nb=1
    fi
    emph "$w"
    # A window that ASCII blanks alone are left of needs no ws, whose runs of blanks take it a pass a halving.
    if [[ $EM == *[!$' \t\r\v\f']* ]]; then ws "$EM"; else WS=''; fi
    if [ -n "$WS" ]; then
      if [ -n "$A" ] && { [ -n "$gap" ] || lead_blank "$EM"; }; then A+=' ' alen=$((alen + 1)); fi
      A+=$WS
      units "$WS"
      alen=$((alen + U))
      gap=''
      trail_blank "$EM" && gap=1
    elif [ -n "$EM" ] && [ -n "$A" ]; then
      gap=1
    fi
    if (( alen > GOAL_MOST )); then
      # The cut needs its first 199 units, in 597 bytes at most.
      GOAL=${A:0:1024} GLEN=$alen GOVER=1
      (( o < n )) || [ -z "$whole" ] || GOVER=''
      goal_said
      return 0
    fi
  done
  [ -n "$whole" ] || return 2
  GOAL=$A GLEN=$alen
  # A list mark with blanks alone after it is no mark: it is the goal (its digits are ASCII, one unit each).
  [ -n "$nb" ] || GOAL=${mark:0:1024} GLEN=${#mark}
  goal_said
  return 0
}

# A block of GOAL.md, READ_BLOCK bytes at most, into BLOCK: status 1 at the file's end. read -N reads a file in
# blocks; it is bash 4.1's, and read -d '' -n, which macOS's bash 3.2 has too, reads a byte at a time (1.5 us a byte
# on Git Bash) and stops at a NUL byte, which both leave out.
if (( BASH_VERSINFO[0] > 4 || (BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 1) )); then
  read_block() { IFS= read -r -N "$1" BLOCK; }
else
  read_block() { IFS= read -r -d '' -n "$1" BLOCK; }
fi

# BLOCK with its blanks of more than one byte made as many spaces as they have bytes, so a line of blanks of every kind
# is looked at in ASCII as a line of spaces is (looking past them one by one took a line 25 us more on Git Bash), and
# a long line's windows fall where they would. It goes LINE_MOST bytes at a time, each piece ended where a character
# starts, since a replacement's time grows with what it is given times what it replaces (32 KB of U+3000 took 65 ms
# whole on Git Bash, 37 ms in pieces). A blank a block's end splits stays as it is, and ws and long_of take it then.
spaced() {
  local b=$BLOCK out='' t n=${#BLOCK} o=0
  while (( o < n )); do
    t=${b:o:LINE_MOST + 4}
    win_end "$t" $(( n - o < LINE_MOST ? n - o : LINE_MOST ))
    t=${t:0:C}
    o=$((o + C))
    if [[ $t == *[$'\xc2\xe1\xe2\xe3\xef']* ]]; then
      [[ $t != *$'\xc2\xa0'* ]] || t=${t//$'\xc2\xa0'/'  '}
      [[ $t != *$'\xe1\x9a\x80'* ]] || t=${t//$'\xe1\x9a\x80'/'   '}
      [[ $t != *$'\xe2\x80'[$'\x80'-$'\x8a\xa8\xa9\xaf']* ]] || t=${t//$'\xe2\x80'[$'\x80'-$'\x8a\xa8\xa9\xaf']/'   '}
      [[ $t != *$'\xe2\x81\x9f'* ]] || t=${t//$'\xe2\x81\x9f'/'   '}
      [[ $t != *$'\xe3\x80\x80'* ]] || t=${t//$'\xe3\x80\x80'/'   '}
      [[ $t != *$'\xef\xbb\xbf'* ]] || t=${t//$'\xef\xbb\xbf'/'   '}
    fi
    out+=$t
  done
  BLOCK=$out
}

# A GOAL.md file -> GOAL, its goal ('' when it has none) cut to PROJECT_GOAL_MOST; GLEN, the goal's length in UTF-16
# units before the cut; GOVER, set when only a start of its line was counted (long_of), and then GLEN is one the
# whole line's is at least; QGOAL, GOAL quoted as said() quotes it; GUNREAD, set when reading stopped (READ_MOST
# bytes, or LINES_MOST lines) before the goal was decided, and then nothing is to be said. GOAL.md is read a block
# at a time, and a line that goes on past a block is joined to the rest of it from the next.
goal_of() {
  GOAL='' GLEN=0 QGOAL='' GOVER='' GUNREAD=''
  [ -f "$1" ] || return 0
  local IFS=$' \t\n' block carry='' skip='' tried='' raw s part m got=0 seen=0 eof='' stop=''
  {
    while :; do
      BLOCK=''
      read_block "$READ_BLOCK" || eof=1
      got=$((got + ${#BLOCK}))
      [[ $BLOCK != *[$'\xc2\xe1\xe2\xe3\xef']* ]] || spaced
      block=$BLOCK
      if [ -z "$eof" ] && (( got >= READ_MOST )); then
        read_block 1 || eof=1
        [ -n "$eof" ] || stop=1
      fi
      # Its lines, the empty ones left out, by bash alone (listen.sh's lines_of).
      IFS=$'\n'
      set -f
      part=($block)
      set +f
      IFS=$' \t\n'
      m=${#part[@]}
      # The line the last block ended inside (its start in carry, or skipped) goes on to this block's first
      # newline, or to the file's end, or past this block too.
      if [ -n "$carry$skip" ]; then
        if [[ $block != *$'\n'* ]] && [ -z "$eof" ]; then
          [ -n "$skip" ] || carry=$carry$block
          m=0
        else
          if (( m == 0 )) || [[ $block == $'\n'* ]]; then
            [ -n "$skip" ] || { part=("$carry" "${part[@]}"); m=$((m + 1)); }
          elif [ -n "$skip" ]; then
            part=("${part[@]:1}")
            m=$((m - 1))
          else
            part[0]=$carry${part[0]}
          fi
          carry='' skip='' tried=''
        fi
      fi
      # This block's last line goes on in the next block, unless a newline or the file's end ends it.
      if (( m > 0 )) && [ -z "$eof" ] && [[ $block != *$'\n' ]]; then
        m=$((m - 1))
        carry=${part[m]}
      fi
      # At most LINES_MOST lines are looked at, one not skipped at its first byte (blanks alone, or a mark the engine
      # skips) counting two: on Git Bash a line takes about 15 us through this loop, and one with blanks in front 30.
      for raw in "${part[@]:0:m}"; do
        if (( ++seen > LINES_MOST )); then stop=1 carry=''; break; fi
        case $raw in
          [$' \t\r\v\f']*) case $raw in *[!$' \t\r\v\f']*) ;; *) continue ;; esac ;;
          '#'*|'```'*|'~~~'*|'>'*|'<!--'*|'---'*) continue ;;
        esac
        if (( ++seen > LINES_MOST )); then stop=1 carry=''; break; fi
        case $raw in
          [$' \t\r\v\f']*)
            # Its blanks in front off, by a regular expression: a pattern's time grows with the blanks times the
            # bytes (17 ms for a line of 4,000 blanks and "#").
            [[ $raw =~ $LEAD ]]
            s=${raw:${#BASH_REMATCH[0]}}
            case $s in '#'*|'```'*|'~~~'*|'>'*|'<!--'*|'---'*) continue ;; esac ;;
        esac
        # The goal line, unless blanks not passed above (a long line's, or one a block's end split) hide a mark.
        if (( ${#raw} > LINE_MOST )); then
          long_of "$raw" 1
          case $? in
            0) return 0 ;;
            # A whole line is always decided (job gf2h); were one not, nothing is said, never the next line's goal.
            2) GOAL='' GLEN=0 QGOAL='' GOVER='' GUNREAD=1; return 0 ;;
          esac
          continue
        fi
        ws "$raw"
        case $WS in ''|'#'*|'```'*|'~~~'*|'>'*|'<!--'*|'---'*) continue ;; esac
        goal_in "$WS"
        goal_said
        return 0
      done
      if [ -n "$stop" ]; then
        # Read no further: the line it stopped inside may still be decided by what was read of it.
        if [ -n "$carry" ] && long_of "$carry" ''; then return 0; fi
        GOAL='' GLEN=0 QGOAL='' GOVER='' GUNREAD=1
        return 0
      fi
      [ -z "$eof" ] || return 0
      # A long line that goes on is looked at once, in its first two windows: they may decide it (case 10's goal
      # line of 280,000 characters is read in one block, not 256 KB), or show a mark it is skipped for, and then
      # the rest of it is passed, block by block, to its newline.
      if [ -n "$carry" ] && [ -z "$tried" ] && (( ${#carry} > LINE_MOST + 8 )); then
        tried=1
        long_of "${carry:0:2 * LINE_MOST + 8}" ''
        case $? in
          0) return 0 ;;
          1) carry='' skip=1 ;;
        esac
      fi
    done
  } < "$1"
}

# A number with commas, as the engine writes counts: C.
commas() {
  local n=$1 out=''
  while [ ${#n} -gt 3 ]; do out=,${n:${#n}-3}$out; n=${n:0:${#n}-3}; done
  C=$n$out
}

# $1, the project's aisle/ROOM -> ROOM_SAID: which room is this project's, said at a chat's start; '' with no such file or an
# empty one (job sc23). Of 18 fresh chats asked for their project's news without it, 11 answered with another room's; of 26
# with it, none (research/room-file/RESULT.md).
# The file comes with the repository, whoever wrote it, so of its words only an id is said here, never a title; and a link in
# its place is not followed. A listener's wake for another room names that room, and so may the user: both go before this line.
room_of() {
  local line=''
  ROOM_SAID=''
  [ -f "$1" ] && [ ! -L "$1" ] || return 0
  # Up to the first NUL (-d ''): read drops NULs uncounted, and 1 MB of them held a chat's start for ten seconds.
  IFS= read -r -d '' -n 200 line < "$1" || :
  line=${line%%$'\n'*}
  ws "$line"
  [ -n "$WS" ] || return 0
  if [[ $WS =~ $ROOM_ID ]]; then ROOM_SAID=" Its AIsle room is $WS (aisle/ROOM, its title on the second line): pass that id as room on every AIsle call for this project, unless your user has named another or a wake names one."
  else ROOM_SAID=" Its AIsle room is named on the first line of aisle/ROOM: pass that line as room on every AIsle call for this project, unless your user has named another or a wake names one."; fi
  ROOM_SAID="$ROOM_SAID If an answer says this sign-in is not in that room, tell your user the room's title and the one step the answer names (none named: an invite from whoever runs that room), and never another room's news as this project's."
}

# $1, the project's folder -> PLAN_SAID, in a folder with no server behind it (git names no remote): where its plan is, the
# job of it that comes next, and, where Git has no name, how the first commit gets one. '' in every other folder: with a
# remote, other computers may work on the plan too, and a chat hears what it always heard. (job sp4) A person's "go on" in a
# new chat found the plan by the biggest skill there is, its number moved once in an evening of four jobs, and the evening's
# first commit failed with "Author identity unknown".
# Of the plan only an id is said, never a title, and none so long that it could be a sentence: the file may be anybody's. The next job is the one that the engine's
# readyReport (engine/aisle/plan.mjs) has first among the AI's: one in progress before one not started, optional and low ones
# last. A job held by more than ids in its Blocks (waits:, held:, until:, wall:, words) or ordered by a step is not judged
# here: were it the next, or did an id stand twice in the plan, none is named. (A reader drew 1,500 odd plans: in 23 it names
# another free job of the AI's than the engine's first, in none one that cannot start.) test/sp4-second-evening.test.mjs holds this copy
# to the engine.
plan_of() {
  local prog='' jobs='' named='' next='' repo=$1/.git l='' files=("$1/aisle/PLAN.md")
  PLAN_SAID=''
  [ -f "$1/aisle/PLAN.md" ] && [ ! -L "$1/aisle" ] && [ ! -L "$1/aisle/PLAN.md" ] || return 0   # a link may lead to another folder's plan
  # Most folders have a remote and end here, with no program started: the repository's own settings name it (a worktree's stand
  # in the repository it belongs to). What git takes in from elsewhere is asked of git, below.
  [ ! -f "$repo" ] || { IFS= read -r l < "$repo"; repo=${l#gitdir: }; repo=${repo%/worktrees/*}; }
  [ ! -f "$repo/config" ] || while IFS= read -r l; do case $l in *'[remote "'*) return 0 ;; esac; done < "$repo/config"
  [ -f "$1/aisle/PLAN-DONE.md" ] && [ ! -L "$1/aisle/PLAN-DONE.md" ] && files+=(old=1 "$1/aisle/PLAN-DONE.md")
  IFS= read -r -d '' prog <<'AWK'
{ sub(/\r$/, "") }
conf {
  if ($0 ~ /^remote[.]/) far = 1
  if ($0 ~ /^user[.]name ./) name = 1
  if ($0 ~ /^user[.]email ./) mail = 1
  next
}
far { exit }
/^[ \t]*([-*+][ \t]+|[0-9]+[.)][ \t]+)?[Jj][Oo][Bb][ \t]+[^ \t:|]+[ \t]*:/ {
  s = $0
  sub(/^[ \t]*([-*+][ \t]+|[0-9]+[.)][ \t]+)?[A-Za-z]+[ \t]+/, "", s)
  id = s
  sub(/[ \t]*:.*$/, "", id)
  if (id in st) { if (!old) twice = 1; next }
  sub(/^[^:]*:/, "", s)
  ids[++n] = id
  st[id] = "new"
  m = split(s, f, /[ \t]*[|][ \t]*/)
  for (i = 2; i <= m; i++) {
    l = tolower(f[i])
    if (l ~ /^done when([^a-z0-9_-]|$)/) break
    if (l ~ /^status([^a-z0-9_-]|$)/) {
      l = " " substr(l, 7) " "
      gsub(/[ \t._:-]+/, " ", l)
      st[id] = l ~ /^ (done|completed?|finished) $/ ? "done" : l ~ /^ (in progress|doing|started|working) $/ ? "doing" : l ~ /^ blocked / ? "blocked" : "new"
    }
    else if (l ~ /^owner[ \t:]+(ai|claude)([^a-z0-9]|$)/) ai[id] = 1
    else if (l ~ /^blocks[ \t:]/) on[id] = substr(f[i], 7)
    else if (l ~ /^priority[ \t:]+(optional|low)[ \t.]*$/) last[id] = 1
    else if (l ~ /^closed[ \t]*:/) st[id] = "done"
    else if (l ~ /^(parked[ \t]*:|step[ \t:]+shelf|type[ \t:]+role)/) off[id] = 1
    else if (l ~ /^((waits|held|until|wall)[ \t]*:|step[ \t:])/) odd[id] = 1
  }
}
# Whether every job this one waits for is done.
function free(id,   k, m, w) {
  m = split(on[id], w, /[,;]/)
  for (k = 1; k <= m; k++) {
    gsub(/^[ \t:]+|[ \t]+$/, "", w[k])
    if (w[k] == "" || tolower(w[k]) ~ /^(none|nothing|nobody|no one|no|-|n\/a)( yet| now| so far)?[.!]*$/) continue
    if (w[k] ~ /[ \t]/) odd[id] = 1
    else if (st[w[k]] != "done") return 0
  }
  return 1
}
END {
  if (far || !n) exit
  for (o = 0; o < 2 && !got; o++) for (d = 0; d < 2 && !got; d++) for (k = 1; k <= n && !got; k++) {
    id = ids[k]
    if (ai[id] && !off[id] && last[id] + 0 == o && st[id] == (d ? "new" : "doing") && free(id)) got = id
  }
  print n, name + mail, (got && !odd[got] && !twice && length(got) <= 16 && got ~ /^[A-Za-z0-9._-]+$/ ? got : "")
}
AWK
  read -r jobs named next <<< "$(git -C "$1" config --get-regexp '^(remote[.].*[.]url|user[.](name|email))$' 2>/dev/null | awk "$prog" conf=1 - conf= "${files[@]}" 2>/dev/null)"
  [ -n "$jobs" ] || return 0
  PLAN_SAID=" Its plan is aisle/PLAN.md${next:+, its next job $next}. When your user wants the work to go on, load the skill aisle:resume."
  [ "$named" = 2 ] || ! command -v git > /dev/null || PLAN_SAID=$PLAN_SAID$NO_NAME
}

# Git is here, and this person's own settings give it no name, or no address: read with bash's own commands, for no program is
# started in an empty folder (np0). Settings that take in another file, or that come by the environment, may hold both: then
# nothing is called missing. What it does not read, the folder's own settings and the whole computer's, may hold a name too:
# so the words have Git asked before anything is set, or they would write over it. (job sp4) The first commit of every first evening failed with "Author identity unknown".
nameless() {
  local f l in='' name='' mail=''
  command -v git > /dev/null && [ -z "${GIT_CONFIG_GLOBAL:-}${GIT_CONFIG_COUNT:-}${GIT_AUTHOR_NAME:-}" ] || return 1
  for f in "${HOME:-}/.gitconfig" "${XDG_CONFIG_HOME:-${HOME:-}/.config}/git/config"; do
    [ -f "$f" ] || continue
    while IFS=$' \t' read -r l || [ -n "$l" ]; do
      case $l in
        '['[iI][nN][cC][lL][uU][dD][eE]*) return 1 ;;
        '['[uU][sS][eE][rR]']'*) in=1 ;;
        '['*) in='' ;;
        [nN][aA][mM][eE]*=*[![:space:]]*) name=$name$in ;;
        [eE][mM][aA][iI][lL]*=*[![:space:]]*) mail=$mail$in ;;
      esac
    done < "$f"
  done
  [ -z "$name" ] || [ -z "$mail" ]
}

# $1, a folder: nothing in it yet but papers and pictures, by the names at its top alone. git's folder, Claude Code's, what a
# new repository starts with and what a computer leaves behind do not count. A folder in it, any other file, or instructions
# somebody wrote for an assistant may be somebody's work, more than PAPERS_MOST names are an archive, and a folder inside a
# repository that begins above it (its docs/, say) is that project's, as is one right under a program with no repository
# (its photos/). A folder that shows not even "." may not be read, and may hold anything. (job np0) An owner who opened a new
# folder and said "I have a small hair salon ..." got a mock-up or an advice; with one line at the chat's start they are asked
# first. listen.sh's bring offer asks the same with this function, word for word (test/f19-no-map.test.mjs): one folder, one answer.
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

  # No project's aisle/ at or above the cwd: neither the top level nor the cwd has one, so nothing to say, and no program
  # was started to learn it. ~/AIsle, with the rooms' folders in it, is none (on Windows and a Mac "AIsle" is "aisle"), and a
  # network share ends at //server/share.
  p=$cwd
  while [ "$p" != "${p%/}" ]; do p=${p%/}; done
  while :; do
    if [ -d "$p/aisle" ] && { [ -e "$p/aisle/GOAL.md" ] || [ -e "$p/aisle/PLAN.md" ] || [ -e "$p/aisle/ROOM" ]; }; then found=1; break; fi
    case $p in //*/*/*) p=${p%/*} ;; //*) break ;; */*) p=${p%/*} ;; *) break ;; esac
  done
  if [ -z "$found" ]; then
    [ "$ev" = SessionStart ] && [ -d "$cwd" ] || return 0
    # Not again to a chat that goes on: resumed, or its context made short, it may be building elsewhere by now. Nor to a run
    # that nobody answers: questions would be all it does. One that a chat of the desktop app starts carries the app's mark;
    # there Claude Code itself says that nobody attends (seen on 2.1.355; an older one says nothing).
    re='"source"[[:space:]]*:[[:space:]]*"(resume|compact)"'
    [[ $input =~ $re || ${CLAUDE_CODE_ENTRYPOINT:-} == sdk* || ${CLAUDE_CODE_SESSION_ATTENDED:-1} == 0 ]] && return 0
    no_program "${cwd%/}" || return 0
    text='AIsle: there is no program in this folder yet. If your user says what they want built or what their work needs, load the skill aisle:new-project before you write a file or choose tools. For a question or a command, just answer. One small thing (a script, a page, a text, a table, a picture) you make at once, with blanks for what you were not told, and you ask nothing before it or under it.'
    nameless && text=$text$NO_NAME
    esc "$text"
    printf '{"hookSpecificOutput":{"hookEventName":"%s","additionalContext":"%s"}}' "$ev" "$ESC"
    return 0
  fi
  top=$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null) || top=''
  dir=${top:-$cwd}
  [ -d "$dir/aisle" ] || return 0

  goal_of "$dir/aisle/GOAL.md"
  # Reading stopped before the goal was decided: neither a goal nor "none" is known to be true, so nothing is said.
  [ -z "$GUNREAD" ] || return 0
  if [ "$ev" = SessionStart ]; then
    if [ -z "$GOAL" ]; then
      # Only a project's own aisle/ is told: the skill keeps a chat with no folder in ~/AIsle/<room>, and where a disk takes
      # "AIsle" for "aisle" every chat started in the home folder was told to write a goal there (mission bugs, 2026-12-23).
      [ -e "$dir/aisle/GOAL.md" ] || [ -e "$dir/aisle/PLAN.md" ] || [ -e "$dir/aisle/ROOM" ] || return 0
      text="AIsle: this project has no goal written yet (aisle/GOAL.md line 1). Write it there from what your user has already said, or ask once in one line, and keep working meanwhile."
      room_of "$dir/aisle/ROOM"
      text="$text$ROOM_SAID"
    else
      text="AIsle: this project's goal (aisle/GOAL.md line 1): $QGOAL. Every step serves it."
      if (( GLEN > GOAL_MOST )); then
        commas "$GLEN"
        text="$text It is ${GOVER:+at least }$C characters; shorten aisle/GOAL.md line 1 to $GOAL_MOST at most."
      fi
      room_of "$dir/aisle/ROOM"
      text="$text$ROOM_SAID"
    fi
    plan_of "$dir"
    text="$text$PLAN_SAID"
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
