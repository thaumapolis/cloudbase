#!/usr/bin/env bash
# One acceptance pass, one entry point. The local shell, `nix build` (the flake's `tests`
# derivation) and CI all run this file, so "green here" and "green there" cannot come to mean
# different things.
#
#   nix develop --command bash tools/check.sh              # build + behaviour
#   nix develop --command bash tools/check.sh --browser    # ... the golden frames and two flown days
#
# `--browser` is what CI runs. It is a flag rather than the default because the golden phase
# needs Playwright and a browser, which the flake's `tests` derivation does not carry; asking
# for it without them is a failure, not a skip, since the layer that proves the page paints is
# the one that must never shrug. It also flies the two days the README promises will close: for weeks
# that page asserted a day 1 that had not been flown since the heat went to the clock's, and nothing
# in this file asked. `nix build` therefore checks the build and the model, which
# is everything that can be checked without a browser, and says which phases ran.
#
# Two promises. The committed `index.html` is what `src/` builds to right now, byte for byte:
# the page a preview pane or a Pages URL opens is the generated one, and a stale page should
# be a red build rather than a demo of somebody's last edit. And every `tests/*.test.mjs`
# passes. Neither check has a skip path -- a build that cannot run, a test file missing, or a
# node that is not on PATH are all failures, because a check that silently ran nothing is how
# a green badge comes to mean nothing.
set -euo pipefail
cd "$(dirname "$0")/.."

browser=0
# Recording baselines is the one moment when tests/golden is allowed to be empty. Optional
# input, so an unset variable means "not recording" rather than standing in for a value.
recording="${UPDATE_GOLDEN:-0}"
for arg in "$@"; do
  case "$arg" in
    --browser) browser=1 ;;
    *) echo "check: unknown argument $arg (only --browser)" >&2; exit 2 ;;
  esac
done

if ! command -v node >/dev/null; then
  echo 'check: node is not on PATH -- run it as `nix develop --command bash tools/check.sh`' >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# --- types ---------------------------------------------------------------
# `checkJs`, not a rewrite: the same files, read twice, once by the machine and once by the
# browser. `tsconfig.json` says `strict`, and TypeScript 7 is strict whether or not you ask, so
# there is no mode in which this phase is quietly weaker than the one that found the bugs.
if ! command -v tsc >/dev/null; then
  echo 'check: tsc is not on PATH -- run it as `nix develop --command bash tools/check.sh`' >&2
  exit 1
fi
if types_out="$(tsc -p tsconfig.json 2>&1)"; then
  checked=$(find src -name '*.js' -o -name '*.d.ts' | wc -l)
  echo "types: src/ checks clean under strict ($checked files)"
else
  echo 'check: src/ does not type-check:' >&2
  echo "$types_out" >&2
  exit 1
fi

if node tools/build.mjs "$tmp/index.html" >"$tmp/build.log" 2>&1; then
  if cmp -s index.html "$tmp/index.html"; then
    echo "build: index.html is the current build of src/ ($(wc -c <index.html) bytes)"
  else
    echo "check: index.html is not what src/ builds to. Rebuild with" >&2
    echo "  nix develop --command node tools/build.mjs" >&2
    echo "and commit the result. First difference:" >&2
    cmp index.html "$tmp/index.html" 2>&1 | sed 's/^|  /  /' || true
    exit 1
  fi
else
  echo 'check: the build itself failed:' >&2
  cat "$tmp/build.log" >&2
  exit 1
fi

shopt -s nullglob
tests=(tests/*.test.mjs)
if [ "${#tests[@]}" -eq 0 ]; then
  echo 'check: no tests/*.test.mjs -- nothing was behaviour-checked' >&2
  exit 1
fi
for spec in "${tests[@]}"; do
  node "$spec"
done
echo "check: ${#tests[@]} behaviour tests pass"

# --- the sky's half of the days the README promises ----------------------
# `tools/pilot.mjs` (below, in the browser phase) answers "does a crew reading the panel fly this
# day", which is the claim the README makes. That answer conflates two things, and when it comes
# back negative there was no way to say which half had failed: the air, or the search.
# `tools/corridor.mjs` answers the air's half without a browser, in about a second: it flies the
# day's own course line, never leaves it, and turns the moment the variometer reads a metre a second
# -- the cheapest crew a task can be priced against, because it wastes nothing on looking.
#
# Days 1 and 2 are gated, because those are the two the README says close. Day 3 is printed rather
# than gated: its promise is the distance flown, so whether the line carries a crew home is a fact a
# reader wants and not a contract the game breaks either way.
for day in 1 2; do
  if ! line="$(node tools/corridor.mjs --day "$day" --quiet 2>&1)"; then
    echo "check: day $day's own course line no longer carries a crew that wastes nothing -- the air" >&2
    echo "along the task is short of what the README's day $day claims, whatever the pilot then does:" >&2
    printf '%s\n' "$line" >&2
    exit 1
  fi
  echo "check: day $day's line carries a crew home on the sky alone -- $line"
done
line3="$(node tools/corridor.mjs --day 3 --quiet 2>&1 || true)"
echo "check: day 3 is scored by distance, and its line reads -- $line3"

# --- how bare the sky actually is ---------------------------------------------------------------
# `README.md` tells a reader that the long days are short of sky rather than of routing, and rests
# that claim on how many of the 88 heat sources ever push a column up to the condensation level.
# `tools/skyscan.mjs` was written to keep exactly that sentence honest and then wired to nothing, so
# it went stale anyway: the figure it carried (22-27 of 88) is the best minute of a good first
# quarter-hour, while an average minute of the working afternoon has 16 and the twenty-fifth has a
# handful. The band below is wide on purpose -- it says "about a fifth of the sources reach height in
# an average minute, and a bare sliver of the map reads a metre a second", which is the assertion the
# difficulty is built on -- so doubling convection or moving the sun is a red build with the
# measurement printed beside it, and a reworded README is not.
if ! command -v jq >/dev/null; then
  echo 'check: jq is not on PATH -- the sky probe reports JSON and this phase reads it' >&2
  exit 1
fi
for day in 1 2 3; do
  if ! skyjson="$(node tools/skyscan.mjs --day "$day" --quiet 2>&1)"; then
    echo "check: the sky probe no longer runs for day $day:" >&2
    printf '%s\n' "$skyjson" >&2
    exit 1
  fi
  verdict="$(printf '%s' "$skyjson" | jq -r '
    select(.standingMean >= 8 and .standingMean <= 26 and .share1At900 >= 0.5 and .share1At900 <= 5)
    | "ok"')"
  if [ "$verdict" != "ok" ]; then
    echo "check: day $day's sky has left the regime the README's sparseness claim rests on:" >&2
    printf '%s\n' "$skyjson" >&2
    exit 1
  fi
  said="$(printf '%s' "$skyjson" | jq -r '
    "\(.standingMean) of \(.sources) sources reach height in an " +
    "average minute (peak \(.standingMax), trough \(.standingMin)); " +
    "\(.share1At900)% of the map at 900 m reads +1 m/s"')"
  echo "check: day $day's sky is as bare as the README says -- $said"
done

if [ "$browser" -eq 1 ]; then
  # Every one of these is a thing that has silently produced a green run that looked at
  # nothing: an empty PLAYWRIGHT_ENTRY is read as a module id, and a tests/golden directory
  # that was never committed compares zero frames against zero baselines.
  : "${PLAYWRIGHT_ENTRY:?--browser needs the pinned Playwright; run inside nix develop}"
  : "${PLAYWRIGHT_BROWSERS_PATH:?--browser needs the pinned browsers; run inside nix develop}"
  : "${FONTCONFIG_FILE:?--browser needs the pinned font set; the gauge text sits in the frames}"
  shopt -s nullglob
  goldens=(tests/golden/*.png)
  shopt -u nullglob
  if [ "${#goldens[@]}" -eq 0 ] && [ "$recording" != "1" ]; then
    echo "check: tests/golden holds no baselines, so the browser phase would compare nothing" >&2
    exit 1
  fi
  GOLDEN=1 node tools/capture.mjs
  echo "check: ${#goldens[@]} golden frames match"

  # The flight claims. `README.md` says days 1 and 2 close on the panel alone, and those are the
  # numbers a reader judges the game by, so they are flown here rather than quoted. The whole output
  # is kept and its last line printed, because a README figure that stops matching the CI log should
  # be a red run with the measurement next to it, not a paragraph that quietly goes stale -- which is
  # exactly how this file came to be green over a day 1 nobody could finish.
  for day in 1 2; do
    if ! flown=$(node tools/pilot.mjs --day "$day" --minutes 40 2>&1); then
      echo "check: the pilot no longer closes day $day -- re-measure the flights before repeating the README" >&2
      printf '%s\n' "$flown" >&2
      exit 1
    fi
    echo "check: day $day closes -- ${flown##*$'\n'}"
  done
fi
