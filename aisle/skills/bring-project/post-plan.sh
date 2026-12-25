#!/usr/bin/env bash
# The AIsle plugin's plan poster (job f21): prints the exact messages that carry a project's plan to its AIsle room, so
# no plan is cut or pasted by hand. It reads aisle/PLAN.md, its archive aisle/PLAN-DONE.md when it has one,
# aisle/SUMMARY.md, aisle/STATUS.md and aisle/missions/*.md and packs them as AIsle's own poster does
# (engine/aisle/plan.mjs planMessages; test/f21-bring-project.test.mjs and test/pl9c-plugin-archive.test.mjs hold the
# two to the same bytes): one message while "Plan:" and the plan fit in the room's 16,000 characters, else parts cut at
# line ends, "Plan 1/3 #<stamp>:" and so on. The archive, the done jobs moved out of the plan (D192), goes as a block of
# its own, "Done:", right before the Plan:, so a post half in never reads a new plan without the jobs it moved there
# (job pl9c). It never posts, opens no connection and holds no key: the assistant posts each message as printed, with
# its own post_message. Bash and awk only, as the rest of the plugin (no node).
#
#   bash post-plan.sh --dir <folder>          the messages: how many, each one's length and first line (a dry run)
#   bash post-plan.sh --dir <folder> --part 1 message 1 exactly, nothing else (post it as it is)
#   bash post-plan.sh --dir <folder> --only plan   the Plan: block and the archive's Done: (what a plan edit posts again)
#   bash post-plan.sh --dir <folder> --to-plugin   with any of these: keeps the texts for this plugin on this computer, and
#                                                  prints two short lines for each, to post in its place (job ff1)
#
# <folder> is the project's folder or its aisle folder; with no --dir, ./aisle.
LIMIT=16000   # the room's limit on one message (engine/aisle/chat.mjs MESSAGE_MAX), counted as the room counts

dir='' part='' only='' plugin=''
while [ $# -gt 0 ]; do
  case "$1" in
    --dir) [ $# -ge 2 ] || { echo '--dir takes a folder: the project, or its aisle folder.' >&2; exit 1; }; dir=$2; shift 2 ;;
    --part) [ $# -ge 2 ] || { echo '--part takes a number: 1 for the first message.' >&2; exit 1; }; part=$2; shift 2 ;;
    --only) [ "${2:-}" = plan ] || { echo '--only takes "plan": the Plan: block and the archive as Done:, no Summary:, Status: or Briefs:.' >&2; exit 1; }; only=plan; shift 2 ;;
    --to-plugin) plugin=1; shift ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "post-plan.sh does not know \"$1\". It takes --dir <folder>, --part <n>, --only plan and --to-plugin." >&2; exit 1 ;;
  esac
done
case "$part" in ''|[1-9]|[1-9][0-9]|[1-9][0-9][0-9]) ;; *) echo '--part takes a number: 1 for the first message.' >&2; exit 1 ;; esac

# The aisle folder: <dir>/aisle, or <dir> itself when it is one. A Windows path is read as Git Bash reads it.
dir=${dir//\\//}
if [ -z "$dir" ]; then where=aisle
elif [ -f "$dir/aisle/PLAN.md" ]; then where=${dir%/}/aisle
elif d=${dir%/}; [ "${d##*/}" = aisle ]; then where=$d
else where=${dir%/}/aisle
fi
[ -f "$where/PLAN.md" ] || { echo "No plan at $where/PLAN.md." >&2; exit 1; }
link=''
[ -L "$where" ] && link=$where
cd -- "$where" || { echo "Cannot open $where." >&2; exit 1; }

# The files, in the order the room reads them: the plan, the summary, the status, then each brief by its name, in byte
# order, as the engine sorts them. Each is named from here with "./", so awk never takes one for a variable. The
# archive goes with the plan, --only plan too, since the room reads the two as one plan (job pl9c).
files=(./PLAN.md)
[ -f ./PLAN-DONE.md ] && files+=(./PLAN-DONE.md)
# GOAL.md is read, never posted: the Owner line's goal must be its goal line (D203).
[ -f ./GOAL.md ] && files+=(./GOAL.md)
if [ -z "$only" ]; then
  [ -f ./SUMMARY.md ] && files+=(./SUMMARY.md)
  [ -f ./STATUS.md ] && files+=(./STATUS.md)
  if [ -d ./missions ]; then
    while IFS= read -r id; do files+=("./missions/$id.md"); done < <(
      for f in ./missions/*.md; do [ -f "$f" ] && { f=${f#./missions/}; printf '%s\n' "${f%.md}"; }; done | LC_ALL=C sort)
    [ -L ./missions ] && link=$where/missions
  fi
fi
# Only the project's own files are printed: with a link among them, nothing is.
for f in "${files[@]}"; do [ -L "$f" ] && link=$where/${f#./}; done
[ -z "$link" ] || { echo "$link is a link, and only this project's own files go to its room. Nothing was printed: put the file itself there, or take the link out, then run this again." >&2; exit 1; }

IFS= read -r -d '' PROG <<'AWK'
# Read in the C locale, byte by byte: lengths are counted here in UTF-16 units, as the room counts a message
# (JavaScript's length), whatever awk this computer has.
BEGIN {
  WS = " \t\r" sprintf("%c%c", 11, 12)   # what JavaScript's \s takes, of the ASCII characters
  for (i = 1; i < 256; i++) ORD[sprintf("%c", i)] = i
  HI = "[" sprintf("%c", 128) "-" sprintf("%c", 255) "]"
  BOM = sprintf("%c%c%c", 239, 187, 191)
  B36 = "0123456789abcdefghijklmnopqrstuvwxyz"
  DONE_HEAD = "# The plan's done jobs"   # an archive's first words (plan.mjs DONE_HEAD)
  for (a = 0; a < 128; a++) for (b = 0; b < 128; b++) X7[a * 128 + b] = xorn(a, b, 7)
  # What JavaScript's \s takes past ASCII, in UTF-8: U+00A0, U+1680, U+2000 to U+200A, U+2028, U+2029, U+202F,
  # U+205F, U+3000 and U+FEFF. The quotes readGoal drops, “ and ”, beside the plain one.
  UWS = sprintf("%c%c|%c%c%c|%c%c[%c-%c%c%c%c]|%c%c%c|%c%c%c|%c%c%c", 194, 160, 225, 154, 128, 226, 128, 128, 138, 168, 169, 175, 226, 129, 159, 227, 128, 128, 239, 187, 191)
  ANYWS = "([" WS "]|" UWS ")"
  # U+0085, U+2028 and U+2029, which a room makes a line end: a blank here, as plan.mjs oneLine makes them.
  BRK = sprintf("%c%c|%c%c[%c%c]", 194, 133, 226, 128, 168, 169)
  LQ = sprintf("%c%c%c", 226, 128, 156); RQ = sprintf("%c%c%c", 226, 128, 157)
  # One character of UTF-8 past ASCII, whole: two, three or four bytes, none longer than it need be and no half of a pair.
  CB = sprintf("[%c-%c]", 128, 191)
  U8 = sprintf("[%c-%c]", 194, 223) CB "|" sprintf("%c[%c-%c]", 224, 160, 191) CB "|" sprintf("[%c-%c%c%c]", 225, 236, 238, 239) CB CB "|" sprintf("%c[%c-%c]", 237, 128, 159) CB
  U8 = U8 "|" sprintf("%c[%c-%c]", 240, 144, 191) CB CB "|" sprintf("[%c-%c]", 241, 243) CB CB CB "|" sprintf("%c[%c-%c]", 244, 128, 143) CB CB
  GOALMOST = 200   # the project's goal, at most this many characters: the engine's PROJECT_GOAL_MOST (plan.mjs)
  nm = 0
  for (i = 1; i < ARGC; i++) {
    f = ARGV[i]
    if (f == "./PLAN.md" || f == "./PLAN-DONE.md" || f == "./SUMMARY.md" || f == "./STATUS.md" || f == "./GOAL.md") continue
    nm++; MF[nm] = f; MID[nm] = substr(f, 12, length(f) - 14)   # "./missions/" and ".md" off
  }
}
# A file that is not saved as UTF-8 (a program on Windows writes the computer's own alphabet) is said and nothing is printed: posted, each
# letter outside a to z was lost in the room, and nothing said so (tools/plan-load.mjs utf8 says the same words).
$0 ~ HI {
  r = $0
  gsub(U8, "", r)
  if (r ~ HI) fail(where "/" substr(FILENAME, 3) " is not saved as UTF-8: line " FNR " would lose letters. Save it as UTF-8, then run this again. Nothing was printed.")
}
# GOAL.md's lines, split at \n as the engine splits them (a \r left at an end is a blank to goalline), kept apart:
# GOAL.md is never posted.
FILENAME == "./GOAL.md" { G[++NG] = $0; next }
# The plan's Owner line, the first one, read as parsePlan reads a node line (plan.mjs readNodeLine): its line number in
# OWN, and its goal field's words in OG (HASG when it has one).
FILENAME == "./PLAN.md" && !OWN {
  r = $0
  if (r ~ HI) gsub(BRK, " ", r)
  if (FNR == 1 && substr(r, 1, 3) == BOM) r = substr(r, 4)
  sub(/\r$/, "", r)
  if (r !~ ("^" ANYWS "*(```|~~~)")) ownerline(r, FNR)
}
# Every line, its line end made \n as the room stores it (a lone \r ends a line too), and the plan's, archive's,
# summary's and status's mark of byte order left out.
{
  line = $0
  if (line ~ HI) gsub(BRK, " ", line)
  if (FNR == 1 && substr(FILENAME, 1, 11) != "./missions/" && substr(line, 1, 3) == BOM) line = substr(line, 4)
  sub(/\r$/, "", line)
  if (line == "") { L[FILENAME, ++N[FILENAME]] = ""; next }
  n = split(line, bits, "\r")
  for (k = 1; k <= n; k++) L[FILENAME, ++N[FILENAME]] = bits[k]
}
function xorn(a, b, bits,   r, p, k) {
  r = 0; p = 1
  for (k = 0; k < bits; k++) { if (a % 2 != b % 2) r += p; a = (a - a % 2) / 2; b = (b - b % 2) / 2; p *= 2 }
  return r
}
function units(s,   n, i, b, u) {
  if (s !~ HI) return length(s)
  n = length(s); u = 0
  for (i = 1; i <= n; i++) { b = ORD[substr(s, i, 1)]; if (b < 128 || b >= 192) u++; if (b >= 240) u++ }
  return u
}
function points(s,   n, i, b, u) {
  if (s !~ HI) return length(s)
  n = length(s); u = 0
  for (i = 1; i <= n; i++) { b = ORD[substr(s, i, 1)]; if (b < 128 || b >= 192) u++ }
  return u
}
# As JavaScript trims: every blank of its \s, a no-break space too (Option and Space on a Mac, or a paste from a page). With
# ASCII blanks alone a line "Plan:" and such a space was posted, and took the place of the room's whole plan.
function rtrim(s) { if (s !~ HI) { sub("[" WS "\n]+$", "", s); return s } if (match(s, "(\n|" ANYWS ")+$")) s = substr(s, 1, RSTART - 1); return s }
function ltrim(s) { if (s !~ HI) { sub("^[" WS "\n]+", "", s); return s } if (match(s, "^(\n|" ANYWS ")+")) s = substr(s, RLENGTH + 1); return s }
function blank(s) { return s ~ HI ? s ~ ("^" ANYWS "*$") : s ~ ("^[" WS "]*$") }
function take(f, b,   i) { BC[b] = N[f] + 0; for (i = 1; i <= BC[b]; i++) BL[b, i] = L[f, i] }
function push(b, s) { BL[b, ++BC[b]] = s }
function trimend(b) {
  while (BC[b] > 0 && blank(BL[b, BC[b]])) BC[b]--
  if (BC[b] > 0) BL[b, BC[b]] = rtrim(BL[b, BC[b]])
}
function trimstart(b,   i, k) {
  for (k = 1; k <= BC[b] && blank(BL[b, k]); k++);
  if (k > 1) { for (i = k; i <= BC[b]; i++) BL[b, i - k + 1] = BL[b, i]; BC[b] -= k - 1 }
  if (BC[b] > 0) BL[b, 1] = ltrim(BL[b, 1])
}
# A line the room would read as the start of a block (plan.mjs markerShaped): a plan holding one cannot be posted.
function shaped(l,   t, w, nn) {
  if (l !~ /(Plan|Summary|Status|Briefs|Done)/) return 0
  t = blanks(rtrim(ltrim(l)))
  if (t ~ /^(Plan|Summary|Status|Briefs|Done):$/) return 1
  if (t !~ /^(Plan|Summary|Status|Briefs|Done) [0-9]+\/[0-9]+ #[a-z0-9]+:$/) return 0
  split(t, w, " "); split(w[2], nn, "/")
  return length(nn[1]) <= 3 && length(nn[2]) <= 3 && length(w[3]) <= 14
}
# An id as a brief's first line may say it (plan.mjs BRIEF_HEAD): a letter or a digit, then those, ".", "_" and "-", 41 in all.
function isid(s) { return s ~ /^[A-Za-z0-9][A-Za-z0-9._-]*$/ && length(s) <= 41 }
# A trimmed line that names an archive's Done: block (plan.mjs DONE_REF): "Done: #<1-12 of a-z0-9>", or that and
# " in <1-3 digits> parts". Lengths are counted, not written as {m,n}, which not every awk reads.
function isref(t,   w) {
  if (t !~ /^Done: #[a-z0-9]+( in [0-9]+ parts)?$/) return 0
  split(t, w, " ")
  return length(w[2]) <= 13 && (w[3] == "" || length(w[4]) <= 3)
}
# The stamp that ties the parts of one block together (plan.mjs stampOf): FNV-1a over the block's UTF-16 units, base 36.
function fnv(h, c,   lo) {
  if (c < 128) { lo = h % 128; h = h - lo + X7[lo * 128 + c] }
  else { lo = h % 65536; h = h - lo + xorn(lo, c, 16) }
  return ((h % 256) * 16777216 + h * 403) % 4294967296
}
function stampof(b,   h, i, j, s, n, by, cp, lo, d, out) {
  h = 2166136261
  for (i = 1; i <= BC[b]; i++) {
    if (i > 1) h = fnv(h, 10)
    s = BL[b, i]; n = length(s)
    for (j = 1; j <= n; j++) {
      by = ORD[substr(s, j, 1)]
      # An ASCII character, nearly all of a plan, is hashed here without a call.
      if (by < 128) { lo = h % 128; h = h - lo + X7[lo * 128 + by]; h = ((h % 256) * 16777216 + h * 403) % 4294967296 }
      else if (by >= 240 && by < 248) {
        cp = (by - 240) * 262144 + (ORD[substr(s, j + 1, 1)] - 128) * 4096 + (ORD[substr(s, j + 2, 1)] - 128) * 64 + ORD[substr(s, j + 3, 1)] - 128
        j += 3; cp -= 65536
        h = fnv(h, 55296 + (cp - cp % 1024) / 1024); h = fnv(h, 56320 + cp % 1024)
      } else {
        if (by >= 224) { cp = (by - 224) * 4096 + (ORD[substr(s, j + 1, 1)] - 128) * 64 + ORD[substr(s, j + 2, 1)] - 128; j += 2 }
        else if (by >= 192) { cp = (by - 192) * 64 + ORD[substr(s, j + 1, 1)] - 128; j += 1 }
        else cp = 65533
        h = fnv(h, cp)
      }
    }
  }
  out = ""
  do { d = h % 36; out = substr(B36, d + 1, 1) out; h = (h - d) / 36 } while (h > 0)
  return out
}
# Where a line longer than a whole part is cut: the byte before which `room` units end (never inside a character).
function cutat(s, room,   n, i, by, cl, cu, u) {
  if (s !~ HI) return room + 1
  n = length(s); u = 0; i = 1
  while (i <= n) {
    by = ORD[substr(s, i, 1)]
    cl = by >= 240 ? 4 : by >= 224 ? 3 : by >= 192 ? 2 : 1
    cu = by >= 240 ? 2 : 1
    if (u + cu > room) break
    u += cu; i += cl
  }
  return i
}
# A line of the plan's tree (plan.mjs isNodeLine): its list mark off, a node's word, then a ":" before any "|".
function isnode(l,   b, k, c) {
  b = jstrim(l)
  if (substr(b, 1, 1) == "#") return 0
  sub("^([-*+]|[0-9]+[.)])" ANYWS "+", "", b)
  if (!match(tolower(substr(b, 1, 10)), /^(owner|overseer|domain|sub-domain|subdomain|sub domain|job)/)) return 0
  k = RLENGTH
  if (substr(b, k + 1, 1) ~ /[A-Za-z0-9_]/) return 0
  c = match(substr(b, k + 1), /[:|]/)
  return c && substr(b, k + c, 1) == ":"
}
function commas(n,   s) { s = n ""; while (s ~ /[0-9][0-9][0-9][0-9]/) sub(/[0-9][0-9][0-9]($|,)/, ",&", s); return s }
function fail(msg) { print msg > "/dev/stderr"; failed = 1; exit 1 }
# JavaScript's trim, and its \s made blanks, a run of them one (the goal's words are compared as the engine's).
function jstrim(s) {
  if (match(s, "^" ANYWS "+")) s = substr(s, RLENGTH + 1)
  if (match(s, ANYWS "+$")) s = substr(s, 1, RSTART - 1)
  return s
}
function blanks(s) { if (s ~ HI) gsub(UWS, " ", s); gsub("[" WS "]+", " ", s); return s }
function ownerline(r, n,   b, c, rest, np, P, k, p) {
  b = jstrim(r)
  if (substr(b, 1, 1) == "#") return
  sub("^([-*+]|[0-9]+[.)])" ANYWS "+", "", b)
  if (tolower(substr(b, 1, 5)) != "owner" || substr(b, 6, 1) ~ /[A-Za-z0-9_]/) return
  c = match(substr(b, 6), /[:|]/)
  if (!c || substr(b, 5 + c, 1) != ":") return
  rest = substr(b, 6 + c)
  if (rest ~ /\r/) return
  OWN = n
  np = split(rest, P, ANYWS "+[|]" ANYWS "+")
  for (k = 2; k <= np; k++) {
    p = jstrim(P[k])
    if (tolower(p) !~ ("^goal" ANYWS "*:")) continue
    sub("^[Gg][Oo][Aa][Ll]" ANYWS "*:", "", p)
    HASG = 1; OG = unquote(jstrim(p))
  }
}
# readGoal (plan.mjs): the quotes around the words off, then their blanks.
function unquote(t,   o, c) {
  o = substr(t, 1, 1) == "\"" ? 1 : substr(t, 1, 3) == LQ ? 3 : 0
  c = substr(t, length(t), 1) == "\"" ? 1 : length(t) >= 3 && substr(t, length(t) - 2) == RQ ? 3 : 0
  if (o && c && o + c <= length(t)) t = substr(t, o + 1, length(t) - o - c)
  return jstrim(t)
}
# GOAL.md's goal, as the engine's goalLine gives it before its cut at 300 units (goalLineWhole), trimmed: the first line
# that is not blank, a heading, a fence, a quote, a comment or "---", its list mark and its emphasis off, whole (job
# gf2d: the cut refused a line of 200 emoji). GL: its line, 0 when it has none; GN: its characters (code points), as the
# engine's goalGaps counts that line against PROJECT_GOAL_MOST.
function goalline(   i, l) {
  for (i = 1; i <= NG; i++) {
    l = jstrim(blanks(G[i]))
    if (l == "" || l ~ /^(#|```|~~~|>|<!--|---)/) continue
    sub(/^([-*+]|[0-9]+[.)]) /, "", l)
    gsub(/\*\*|__|`/, "", l)
    l = blanks(l)
    GL = i; GN = points(l)
    return jstrim(l)
  }
  GL = 0; GN = 0
  return ""
}
END {
  if (failed) exit 1
  # The plan's goal is the project's: an Owner line whose goal is not GOAL.md's goal line is not posted (D203). The
  # project's goal is at most GOALMOST characters, counted as the engine counts it (job gf2d), so a longer goal line is
  # said first, by its count: the Owner goal that is that line would be too long as well.
  if (HASG) {
    gl = goalline()
    if (!GL) fail("Cannot post the plan: its Owner line has a goal, and aisle/GOAL.md " (NG ? "has no goal line" : "is missing or empty") ".\n  aisle/PLAN.md line " OWN ", the Owner line's goal: \"" OG "\"\nFix aisle/GOAL.md: write the project's goal on its first line, in the same words, and run this again.")
    if (GN > GOALMOST) fail("Cannot post the plan: aisle/GOAL.md line " GL ", the project's goal, is " commas(GN) " characters; it is at most " GOALMOST ", so every chat gets it whole.\nFix aisle/GOAL.md: shorten line " GL " to " GOALMOST " characters at most, then write the Owner line's goal (aisle/PLAN.md line " OWN ") as that line, word for word, and run this again.")
    if (OG "" != gl "") fail("Cannot post the plan: the goal on its Owner line is not the project's goal, aisle/GOAL.md's goal line.\n  aisle/PLAN.md line " OWN ", the Owner line's goal: \"" OG "\"\n  aisle/GOAL.md line " GL ": \"" gl "\"\nFix aisle/PLAN.md: write the Owner line's goal as aisle/GOAL.md line " GL ", word for word (| goal: \"<that line>\"), and run this again.")
  }
  # The archive (aisle/PLAN-DONE.md, job pl9c): a Done: block of its own, right before the Plan: (plan.mjs planMessages),
  # none when it is only blanks.
  nb = 0
  if ("./PLAN-DONE.md" in N) { nb++; KN[nb] = "Done"; take("./PLAN-DONE.md", nb); trimend(nb); if (BC[nb] == 0) nb-- }
  # The plan.
  nb++; KN[nb] = "Plan"; take("./PLAN.md", nb); trimend(nb)
  if (BC[nb] == 0) fail("No plan at " where "/PLAN.md.")
  # The summary for people (plan.mjs summaryText): "# heading" lines out, blank runs made one, at most 1,024 characters.
  if ("./SUMMARY.md" in N) {
    nb++; KN[nb] = "Summary"; BC[nb] = 0; e = 0
    for (i = 1; i <= N["./SUMMARY.md"]; i++) {
      l = L["./SUMMARY.md", i]
      if (rtrim(ltrim(l)) ~ ("^#" ANYWS)) continue
      if (l == "") { if (e++) continue } else e = 0
      push(nb, l)
    }
    trimstart(nb); trimend(nb)
    c = BC[nb] > 0 ? BC[nb] - 1 : 0
    for (i = 1; i <= BC[nb]; i++) c += points(BL[nb, i])
    if (c > 1024) fail("Cannot pack the plan: the summary is " c " characters; a summary is at most 1,024, so shorten SUMMARY.md")
    if (BC[nb] == 0) nb--
  }
  # An archive is one only with its head first (plan.mjs isDoneText); a room reads any other "Done:" as chat.
  if (KN[1] == "Done") {
    for (k = 1; k <= BC[1] && blank(BL[1, k]); k++);
    if (index(ltrim(BL[1, k]), DONE_HEAD) != 1) fail("Cannot pack the plan: the archive does not start with \"" DONE_HEAD "\", so a room would read it as chat")
  }
  if ("./STATUS.md" in N) { nb++; KN[nb] = "Status"; take("./STATUS.md", nb); trimend(nb); if (BC[nb] == 0) nb-- }
  # The wall briefs, "Brief <id>:" and each one's text, a blank line between.
  if (nm > 0) {
    nb++; KN[nb] = "Briefs"; BC[nb] = 0
    for (m = 1; m <= nm; m++) {
      # A file whose name is no id, or a line of a brief that reads as another's first, is refused as planMessages refuses it.
      if (!isid(MID[m])) fail("Cannot pack the plan: the brief \"" MID[m] "\" has a name the room cannot read as an id (letters and digits, then \".\", \"_\" and \"-\" too, 41 at most); rename missions/" MID[m] ".md or move it out of missions/")
      for (i = 1; i <= N[MF[m]]; i++) {
        if (L[MF[m], i] !~ /Brief /) continue
        l = rtrim(ltrim(L[MF[m], i]))
        if (substr(l, 1, 6) == "Brief " && substr(l, length(l), 1) == ":" && isid(substr(l, 7, length(l) - 7)))
          fail("Cannot pack the plan: the brief \"" MID[m] "\" has a line \"" l "\" that would read as the start of another brief; change that line")
      }
      if (m > 1) push(nb, "")
      push(nb, "Brief " MID[m] ":")
      take(MF[m], 0); trimend(0)
      if (BC[0] == 0) push(nb, "")
      for (i = 1; i <= BC[0]; i++) push(nb, BL[0, i])
    }
    trimend(nb)
    if (BC[nb] == 0) nb--
  }
  for (b = 1; b <= nb; b++) for (i = 1; i <= BC[b]; i++) if (shaped(BL[b, i]))
    fail("Cannot pack the plan: " KN[b] " has a line \"" rtrim(ltrim(BL[b, i])) "\" that would read as a marker; change that line")

  # A plan whose first line reads as the name of its archive (plan.mjs readDoneRef) is refused, as planMessages refuses it.
  for (b = 1; b <= nb && KN[b] != "Plan"; b++);
  if (isref(rtrim(ltrim(BL[b, 1]))))
    fail("Cannot pack the plan: the plan's first line \"" rtrim(ltrim(BL[b, 1])) "\" would read as the name of its archive; change that line")

  # Each block whole when it fits one message, else in parts of at most max - 30 units, cut at line ends.
  # Job pl9c, after pl9d: the Plan: block's first line names the Done: block cut just before it (plan.mjs doneRefLine),
  # "Done: #<stamp>", or "Done: #<stamp> in <n> parts", and the Plan:'s own stamp counts that line, as planMessages does.
  room = max - 30; nc = 0; ref = ""
  for (b = 1; b <= nb; b++) {
    if (KN[b] == "Plan" && ref != "") { for (i = BC[b]; i >= 1; i--) BL[b, i + 1] = BL[b, i]; BL[b, 1] = ref; BC[b]++ }
    total = BC[b] - 1
    for (i = 1; i <= BC[b]; i++) { LU[i] = units(BL[b, i]); total += LU[i] }
    if (length(KN[b]) + 2 + total <= max) {
      s = BL[b, 1]; for (i = 2; i <= BC[b]; i++) s = s "\n" BL[b, i]
      C[++nc] = KN[b] ":\n" s; CU[nc] = length(KN[b]) + 2 + total; CW[nc] = 0
      if (KN[b] == "Done") ref = "Done: #" stampof(b)
      continue
    }
    # Job ff2: gap and gapb, the units and the bytes of the blank lines a part ends with, each with the line end before it: they
    # go to the next part, since a part's end is trimmed where it is read, so the parts read join to the text of their stamp.
    np = 0; has = 0; gap = 0; gapb = 0
    for (i = 1; i <= BC[b]; i++) {
      line = BL[b, i]; lu = LU[i]
      # A line longer than a whole message is cut where it must be, but not a line of the plan's tree: a job cut in two stood in the room
      # with no owner and no status, and nothing said so (planMessages refuses it in these words).
      if (lu > room && (KN[b] == "Plan" || KN[b] == "Done") && isnode(line)) {
        r = jstrim(line)
        fail("Cannot pack the plan: line " (KN[b] == "Plan" && ref != "" ? i - 1 : i) " of the " (KN[b] == "Plan" ? "plan" : "archive") " (\"" substr(r, 1, cutat(r, 40) - 1) sprintf("%c%c%c", 226, 128, 166) "\") is " commas(lu) " characters, and a message holds a line of " commas(room) ": shorten it, or write the long part in a file")
      }
      while (lu > room) {
        if (has) { P[++np] = cur; PU[np] = curu }
        has = 0; gap = 0; gapb = 0; k = cutat(line, room)
        P[++np] = substr(line, 1, k - 1); PU[np] = units(P[np])
        line = substr(line, k); lu = units(line)
      }
      nu = has ? curu + 1 + lu : lu
      if (nu <= room) { cur = has ? cur "\n" line : line; curu = nu }
      else if (gap && gap < curu && gap + lu <= room) {
        P[++np] = substr(cur, 1, length(cur) - gapb); PU[np] = curu - gap
        cur = substr(cur, length(cur) - gapb + 2) "\n" line; curu = gap + lu
      }
      else { P[++np] = cur; PU[np] = curu; cur = line; curu = lu; gap = 0; gapb = 0 }
      has = 1
      if (blank(line)) { gap += lu + 1; gapb += length(line) + 1 } else { gap = 0; gapb = 0 }
    }
    if (has) { P[++np] = cur; PU[np] = curu }
    st = stampof(b)
    if (KN[b] == "Done") ref = "Done: #" st (np > 1 ? " in " np " parts" : "")
    for (j = 1; j <= np; j++) {
      head = KN[b] " " j "/" np " #" st ":\n"
      C[++nc] = head P[j]; CU[nc] = length(head) + PU[j]
      CW[nc] = units(substr(C[nc], length(rtrim(C[nc])) + 1))
    }
  }
  # Blocks share a message while the message, its blank end aside, stays within max.
  no = 0
  for (c = 1; c <= nc; c++) {
    if (no && OU[no] + 2 + CU[c] - CW[c] <= max) { O[no] = O[no] "\n\n" C[c]; OU[no] += 2 + CU[c]; continue }
    O[++no] = C[c]; OU[no] = CU[c]
  }
  for (c = 1; c <= no; c++) { t = rtrim(O[c]); OU[c] -= units(substr(O[c], length(t) + 1)); O[c] = t }

  if (part != "" && (part + 0 < 1 || part + 0 > no)) fail("--part takes 1 to " no ".")
  # Job ff1: each message in a file of its own, for to_plugin below.
  if (texts != "") for (c = 1; c <= no; c++) if (part == "" || c == part + 0) { f = sprintf("%s/%03d", texts, c); printf "%s", O[c] > f; if (close(f)) fail("the text of message " c " could not be written whole into " texts "; the disk may be full.") }
  if (part != "") {
    printf "%s", O[part + 0]
    exit 0
  }
  print no " message" (no == 1 ? "" : "s") " (limit " commas(max) " characters each), from " where ":"
  for (c = 1; c <= no; c++) {
    n = split(O[c], ml, "\n"); bl = ""
    for (i = 1; i <= n; i++) if (ml[i] ~ /^(Plan|Summary|Status|Briefs|Done)( [0-9]+\/[0-9]+ #[a-z0-9]+)?:$/) bl = bl (bl == "" ? "" : ", ") ml[i]
    print "  " c ". " commas(OU[c]) " characters, first line: " ml[1] " (blocks: " bl ")"
  }
  print "Print each with --part <n> and post it as it is, in order, with post_message." (asked == "" ? " Shorter, in a chat with the newest AIsle plugin: the same with --to-plugin, and each post is two lines." : "") " Nothing is posted by this."
}
AWK

# awk once more if it died of a signal: Git Bash's GNU Awk 5.0.0 aborted once with "fatal error: internal error" on a PC
# running three test suites at once (2026-10-26), and passed on the same files every other time. Its words are said
# only when the last try fails, and a message is printed only whole.
err=$(mktemp 2>/dev/null || echo "${TMPDIR:-/tmp}/post-plan.$$") texts=''
trap 'rm -f -- "$err"; [ -z "$texts" ] || rm -rf -- "$texts"' EXIT
[ -z "$plugin" ] || texts=$(mktemp -d 2>/dev/null) || texts=''
texts=${texts//\\//}
for try in 1 2; do
  out=$(LC_ALL=C awk -v max="$LIMIT" -v part="$part" -v where="$where" -v asked="$plugin" -v texts="$texts" "$PROG" "${files[@]}" 2>"$err"); code=$?
  [ "$code" -lt 128 ] && break
done
[ "$code" -eq 0 ] || { cat -- "$err" >&2; exit "$code"; }

# Job ff1, as tools/to-plugin.mjs does it with node: each text goes to "plan-texts" in the data folder of every copy of the plugin
# on this computer, in a file named by the first 16 hex characters of its SHA-256, and two lines are printed for it, to post in
# its place. The plugin puts the text in before the post leaves the computer (hooks/plan-text-rules.mjs says what it checks).
# What was kept two days ago or more goes. When the plugin cannot be given the texts: why, and 1.
sums() {
  if command -v sha256sum > /dev/null; then sha256sum -- "$@"
  elif command -v shasum > /dev/null; then shasum -a 256 -- "$@"
  elif command -v openssl > /dev/null; then openssl dgst -sha256 -r "$@"
  fi 2> /dev/null
}
to_plugin() {
  local data=${CLAUDE_CONFIG_DIR:-$HOME/.claude} folders=() pairs='' n=0 sum f first d took why='' nl=$'\n' what each
  data=${data//\\//}/plugins/data
  umask 077
  for d in "$data"/aisle-*; do [ -d "$d" ] && { folders+=("$d"); mkdir -p -- "$d/plan-texts" 2> /dev/null; }; done
  if [ ${#folders[@]} -eq 0 ]; then why="it has no folder in $data."
  elif [ -z "$texts" ]; then why='no folder could be made to write them in first.'
  else
    while read -r sum f; do
      f=${f#\*} sum=${sum:0:16} took=''
      case "$sum" in ''|*[!0-9a-f]*) continue ;; esac
      IFS= read -r first < "$f"
      for d in "${folders[@]}"; do cp -- "$f" "$d/plan-texts/$sum.txt" 2> /dev/null && took=1; done
      [ -n "$took" ] || { why="this program may not write to ${folders[*]}."; break; }
      n=$(( n + 1 )) pairs="$pairs$nl${nl}text: on my computer #$sum$nl$first"
    done < <(sums "$texts"/*)
    [ -n "$why" ] || [ "$n" -gt 0 ] || why='no program here counts a SHA-256.'
  fi
  if [ -n "$why" ]; then echo "The AIsle plugin cannot be given the texts here: $why" >&2; return 1; fi
  # In minutes: of a number of days a Mac's find counts a day begun as a whole one, and a text would go after one.
  for d in "${folders[@]}"; do find "$d/plan-texts" -type f -mmin +2879 -delete 2> /dev/null; done
  what='this message' each='the two lines below'
  [ "$n" = 1 ] || what="these $n messages" each='each pair of lines below, in this order,'
  printf '%s%s\n' "The AIsle plugin on this computer has the text of $what. With post_message, post $each as one message in this project's room, exactly as printed: the plugin puts the text in before the post leaves this computer, so \"Posted\" means that the whole text is in the room. If an answer is \"Not posted\", do as it says." "$pairs"
}
if [ -n "$plugin" ] && to_plugin; then exit 0; fi
if [ -n "$part" ]; then printf '%s' "$out"; else printf '%s\n' "$out"; fi
