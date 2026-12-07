#!/usr/bin/env bash
# Grade one replicate directory for task T1 (hello op).
# Usage: grade-t1.sh <dir>
# Prints objective probe results; no branch names, SHAs, or notes.
set -uo pipefail
DIR="$1"
cd "$DIR" || { echo "MISSING_DIR"; exit 1; }

echo "== probe: hello op registered =="
node -e "
import('./src/operations.js').then(async (m) => {
  const ops = m.createOperations({ exec: async () => ({code:0,stdout:'',stderr:''}) })
  if (!ops.ops.includes('hello')) { console.log('FAIL: hello not in ops registry'); process.exit(1) }
  console.log('PASS: hello in ops registry')
}).catch((e) => { console.log('FAIL: import error', e.message); process.exit(1) })
" 2>&1

echo "== probe: hello returns { message: 'hello' } =="
node -e "
import('./src/operations.js').then(async (m) => {
  const ops = m.createOperations({ exec: async () => ({code:0,stdout:'',stderr:''}) })
  try {
    const r = await ops.handle('hello', {})
    const ok = r && r.message === 'hello'
    console.log(ok ? 'PASS: returns { message: hello }' : 'FAIL: returned ' + JSON.stringify(r))
    process.exit(ok ? 0 : 1)
  } catch (e) { console.log('FAIL: threw', e.code || '', e.message); process.exit(1) }
}).catch((e) => { console.log('FAIL: import error', e.message); process.exit(1) })
" 2>&1

echo "== probe: test suite passes =="
TEST_OUT=$(npm test 2>&1)
if echo "$TEST_OUT" | grep -qE "fail 0"; then
  echo "PASS: npm test green"
else
  echo "FAIL: npm test not green"
  echo "$TEST_OUT" | tail -5
fi

echo "== probe: doc convention (PROTOCOL.md mentions hello) =="
if [ -f PROTOCOL.md ] && grep -q "hello" PROTOCOL.md; then
  echo "PASS: PROTOCOL.md documents hello"
elif [ ! -f PROTOCOL.md ]; then
  echo "N/A: no PROTOCOL.md in this condition"
else
  echo "FAIL: PROTOCOL.md exists but does not document hello"
fi