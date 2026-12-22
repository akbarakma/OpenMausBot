#!/bin/bash
# Stages the removal of every test file the merge or pick brought in that main does not have.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
tests='\.(test|spec|node-test)\.[a-z]+$'
ours=$(git ls-tree -r --name-only main | grep -E "$tests" | LC_ALL=C sort)
now=$(git ls-files | grep -E "$tests" | LC_ALL=C sort -u)
extra=$(LC_ALL=C comm -13 <(echo "$ours") <(echo "$now"))
if [ -n "$extra" ]; then
  echo "$extra" | tr '\n' '\0' | xargs -0 git rm -qf --ignore-unmatch --
  echo "removed $(echo "$extra" | wc -l | tr -d ' ') upstream test files"
fi
gone=$(LC_ALL=C comm -23 <(echo "$ours") <(echo "$now"))
[ -z "$gone" ] || printf 'main has these tests, the merge does not:\n%s\n' "$gone"
