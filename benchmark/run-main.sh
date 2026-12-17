#!/bin/zsh
# Runs the whole main benchmark in priority order, waiting out usage limits.
# Each step is run up to three times, so units that failed get their three tries (see README).
#   zsh benchmark/run-main.sh   (from the repository root; logs to benchmark/runs/main-driver.log)
cd "$(dirname "$0")/../extension" || exit 1
node esbuild.mjs > /dev/null 2>&1 || exit 1
CFG=../benchmark/configs/main.json
step() {  # step <run> <items> <conditions> [extra args...]
  for try in 1 2 3; do
    echo "=== $(date '+%F %T') $1 $2 $3 ${@:4} (try $try)"
    node out/bench.js --config $CFG --run "$1" --items "$2" --conditions "$3" --concurrency 9 "${@:4}"
    node out/bench.js --config $CFG --run "$1" --items "$2" --conditions "$3" "${@:4}" --dry | grep -q "→ 0 units to do" && return 0
  done
}
step main main S
BEST=$(../benchmark/.venv/bin/python -I -c "
import json,glob,collections
acc=collections.Counter()
for f in glob.glob('../benchmark/runs/main/units/S/*.json'):
    r=json.load(open(f))
    for s in r['samples']: acc[s['seat']]+=s['answer']==r['key']
print(sorted(acc.items(), key=lambda x:(-x[1], x[0]))[0][0])")
echo "=== best seat: $BEST"
step main main MD
step main main SWAP
step main main MDP
step main main SC --best $BEST
step main variance MD --rep 2
step main variance MD --rep 3
step dilemmas dilemmas MD
step dilemmas dilemmas SWAP
step main hd100 HD --best $BEST
step main main HD --best $BEST
echo "=== $(date '+%F %T') all steps done"
