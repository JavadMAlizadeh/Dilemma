#!/bin/zsh
# Runs the official benchmark (OFFICIAL.md) in its frozen priority order: S, MD as 1.1.0, MD as 1.0.2.
# Each step is run up to three times, so units that failed get their three tries; usage limits are waited out.
#   (nohup zsh benchmark/run-official.sh >> benchmark/runs/official-driver.log 2>&1 < /dev/null &)   # from the repository root
# Then: benchmark/.venv/bin/python -I benchmark/analyze_official.py
cd "$(dirname "$0")/../extension" || exit 1
node esbuild.mjs > /dev/null 2>&1 || exit 1
step() {  # step <config> <run> <conditions>
  for try in 1 2 3; do
    echo "=== $(date '+%F %T') $2 $3 (try $try)"
    node out/bench.js --config ../benchmark/configs/$1.json --run "$2" --items hle_order --conditions "$3" --concurrency 9
    node out/bench.js --config ../benchmark/configs/$1.json --run "$2" --items hle_order --conditions "$3" --dry | grep -q "→ 0 units to do" && return 0
  done
}
step official official S
step official-110 official-110 MD
step official official MD
echo "=== $(date '+%F %T') all steps done"
