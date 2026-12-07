import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { createOperations } from '../src/operations.js'

// Docs-as-tests: every mechanically checkable claim in PROTOCOL.md,
// RELEASING.md, AGENTS.md, the release scripts and package.json is asserted
// here, so the prose can stay short without drifting from the code.
// If a test below fails, fix the doc or the code — do not delete the test.

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (rel) => readFileSync(join(root, rel), 'utf8')
// Optional docs: a doc file may legitimately be absent (e.g. a trimmed
// checkout). Tests that depend on one must skip, not fail, when it is gone —
// otherwise deleting a doc breaks unrelated conditions instead of the doc.
const hasDoc = (rel) => existsSync(join(root, rel))

const noopExec = async () => ({ code: 0, stdout: '', stderr: '' })

/** Run one op against a real temp git repo and record the timeoutMs exec saw. */
async function probeTimeout(op, params = {}) {
  const { git, tempDir } = await import('./helpers.mjs')
  const { writeFile } = await import('node:fs/promises')
  const dir = await tempDir('wdx-docs-')
  try {
    await git(['init', '-q', '.'], dir)
    await git(['config', 'user.email', 't@t'], dir)
    await git(['config', 'user.name', 't'], dir)
    await writeFile(join(dir, 'f.txt'), 'hi')
    await git(['add', 'f.txt'], dir)
    await git(['commit', '-qm', 'init'], dir)
  } catch { /* environment lacks git; probes below will simply come up empty */ }
  const captured = []
  const operations = createOperations({
    exec: async (argv, options = {}) => {
      captured.push(options.timeoutMs)
      // Answer the repo/branch probes so the op reaches its real git calls;
      // everything else succeeds with empty output.
      if (argv[1] === 'rev-parse' && argv[2] === '--show-toplevel') {
        return { code: 0, stdout: `${dir}\n`, stderr: '' }
      }
      if (argv[1] === 'rev-parse' && argv[2] === '--abbrev-ref') {
        return { code: 0, stdout: 'main\n', stderr: '' }
      }
      if (argv[1] === 'remote') {
        return { code: 0, stdout: 'origin\n', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  })
  try {
    await operations.handle(op, { cwd: dir, ...params })
  } catch { /* the noop exec answers every git call; timeouts still applied */ }
  return captured
}

test('PROTOCOL.md op table matches the OPS registry exactly', { skip: !hasDoc('PROTOCOL.md') && 'PROTOCOL.md not present in this checkout' }, () => {
  const operations = createOperations({ exec: noopExec })
  const protocol = read('PROTOCOL.md')
  const documented = new Set(
    [...protocol.matchAll(/`([a-zA-Z]+)`/g)].map((m) => m[1])
      .filter((name) => operations.ops.includes(name)),
  )
  const missing = operations.ops.filter((op) => !documented.has(op))
  assert.deepEqual(missing, [], `PROTOCOL.md does not document ops: ${missing.join(', ')}`)
})

test('PROTOCOL.md error-code table matches codes thrown by the host', { skip: !hasDoc('PROTOCOL.md') && 'PROTOCOL.md not present in this checkout' }, () => {
  const protocol = read('PROTOCOL.md')
  // Only the error-code table section counts; other tables (op lists) must not
  // leak into the code set.
  const section = protocol.split(/^## /m).find((s) => s.startsWith('2. HTTP RPC')) ?? protocol
  const tableCodes = new Set(
    [...section.matchAll(/^\|\s*`([a-z-]+)`\s*\|/gm)].map((m) => m[1]),
  )
  const source = ['src/operations.js', 'src/ai.js', 'index.js']
    .map((rel) => read(rel))
    .join('\n')
  const thrown = new Set([...source.matchAll(/code:\s*'([a-z-]+)'/g)].map((m) => m[1]))
  // The sync error mapper turns Chinese git messages into codes positionally.
  const mapping = source.match(/没有配置远端[\s\S]*?'dirty'/)
  assert.ok(mapping, 'operations.js lost the no-remote/detached/dirty mapping')
  for (const m of mapping[0].matchAll(/'([a-z-]+)'/g)) thrown.add(m[1])
  // index.js maps a missing/inaccessible cwd to cwd-unavailable.
  const indexSrc = read('index.js')
  const cwdMap = indexSrc.match(/missingCwd\s*\?\s*'([a-z-]+)'/)
  assert.ok(cwdMap, 'index.js lost the cwd-unavailable mapping')
  thrown.add(cwdMap[1])
  const undocumented = [...thrown].filter((code) => !tableCodes.has(code))
  assert.deepEqual(undocumented, [], `PROTOCOL.md error table is missing codes: ${undocumented.join(', ')}`)
  const stale = [...tableCodes].filter((code) => !thrown.has(code))
  assert.deepEqual(stale, [], `PROTOCOL.md documents codes no code path throws: ${stale.join(', ')}`)
})

test('PROTOCOL.md timeout table matches the timeouts handle() applies', { skip: !hasDoc('PROTOCOL.md') && 'PROTOCOL.md not present in this checkout' }, async () => {
  const protocol = read('PROTOCOL.md')
  const seconds = (label) => {
    const match = protocol.match(new RegExp(`${label}[：:]\\s*(\\d+)s`))
    assert.ok(match, `PROTOCOL.md lost the "${label}" timeout row`)
    return Number(match[1]) * 1000
  }
  const docRead = seconds('只读')
  const docWrite = seconds('写操作')
  const docFetch = seconds('fetch')
  const docSync = seconds('sync/pull/push')
  const docAi = seconds('AI 提交信息')
  const docResolve = seconds('AI 冲突解决')

  // Observable behavior: which timeout each op class actually gets.
  const readTimeouts = await probeTimeout('snapshot')
  // stage: repo probe (read) then `git add` (write). The temp repo makes both
  // probes succeed so the write-timeout branch is observable.
  const writeTimeouts = await probeTimeout('stage', { paths: ['f.txt'] })
  const fetchTimeouts = await probeTimeout('fetch')
  const syncTimeouts = await probeTimeout('sync')
  assert.ok(readTimeouts.length > 0, 'snapshot never reached exec')
  assert.ok(writeTimeouts.length > 0, 'stage never reached exec')
  assert.ok(fetchTimeouts.length > 0, 'fetch never reached exec')
  assert.ok(syncTimeouts.length > 0, 'sync never reached exec')
  assert.equal(docRead, Math.max(...readTimeouts), 'PROTOCOL.md read timeout differs from code')
  assert.equal(docWrite, Math.max(...writeTimeouts), 'PROTOCOL.md write timeout differs from code')
  // fetch runs with the network timeout. sync's inner steps use network/write
  // timeouts inside one abort window sized by timeouts.sync; the sync.js
  // constants must match the documented numbers.
  assert.ok(fetchTimeouts.includes(docFetch), `PROTOCOL.md fetch timeout ${docFetch} not observed in fetch trace`)
  const syncSrc = read('src/sync.js')
  const syncNetwork = Number(syncSrc.match(/export const NETWORK_TIMEOUT = (\d+)/)[1])
  assert.equal(syncNetwork, docFetch, 'sync.js NETWORK_TIMEOUT drifted from PROTOCOL.md fetch timeout')
  assert.ok(syncTimeouts.includes(docWrite), 'sync trace lost the write-timeout step')
  assert.ok(docSync >= docFetch && docSync >= docWrite,
    'PROTOCOL.md sync timeout must cover its fetch/merge/push steps')

  // AI timeouts are constants; assert the doc matches the shipped values.
  const aiSrc = read('src/operations.js')
  const aiTimeout = Number(aiSrc.match(/const AI_TIMEOUT = (\d+)/)[1])
  const resolveAiTimeout = Number(aiSrc.match(/const RESOLVE_AI_TIMEOUT = (\d+)/)[1])
  assert.equal(docAi, aiTimeout, 'PROTOCOL.md AI timeout drifted from AI_TIMEOUT')
  assert.equal(docResolve, resolveAiTimeout, 'PROTOCOL.md resolve-AI timeout drifted from RESOLVE_AI_TIMEOUT')
})

test('publish scripts always target the official npm registry', () => {
  for (const rel of ['scripts/publish-npm.sh', 'scripts/publish-npm.exp', 'scripts/npm-login.exp']) {
    const src = read(rel)
    assert.ok(!/npmmirror|registry\.npmmirror/.test(src), `${rel} must not mention a mirror registry`)
  }
  const sh = read('scripts/publish-npm.sh')
  assert.ok(sh.includes('REGISTRY="https://registry.npmjs.org/"'), 'publish-npm.sh must pin the official registry')
  const exp = read('scripts/publish-npm.exp')
  assert.ok(exp.includes('--registry=https://registry.npmjs.org/'), 'publish-npm.exp must pass --registry explicitly')
})

test('publish script never commits or pushes on its own', () => {
  const sh = read('scripts/publish-npm.sh')
  // Strip comments so prose like "不 commit、不 push" is not parsed as a command.
  // Strip comments (including trailing ones) so prose like "git push ... 由你决定"
  // inside a printf/comment is not parsed as a command the script runs.
  const code = sh.split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .map((line) => line.replace(/(^|\s)#.*$/, '$1'))
    .join('\n')
  // Only look at lines that actually invoke git (start of a command), not
  // strings printed for the user, e.g. printf '后续：git push ... 由你决定'.
  const subcommands = [...code.matchAll(/^\s*git\s+([a-z-]+)/gm)].map((m) => m[1])
  const allowed = new Set(['status', 'tag', 'log', 'rev-parse', 'show', 'diff'])
  const offending = subcommands.filter((sub) => !allowed.has(sub))
  assert.deepEqual(offending, [], `publish-npm.sh runs a non-read-only git command: ${offending.join(', ')}`)
  // A bare `git commit` / `git push` invocation anywhere in executable code.
  assert.ok(!/^\s*git\s+(commit|push)\b/m.test(code), 'publish-npm.sh must not commit or push')
})

test('publish expect script keeps a tight match list', () => {
  const exp = read('scripts/publish-npm.exp')
  for (const marker of ['Press ENTER to open in the browser', 'PUBLISH_DONE', 'PUBLISH_ERROR']) {
    assert.ok(exp.includes(marker), `publish-npm.exp lost marker: ${marker}`)
  }
  const matched = [...exp.matchAll(/^\s*"([^"]+)"/gm)].map((m) => m[1])
  assert.ok(matched.length > 0 && matched.length <= 6, `publish-npm.exp match list grew: ${matched.join(' | ')}`)
})

test('package.json release metadata matches the docs and the tarball promise', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.name, 'dsh-wdx-git')
  assert.equal(pkg.publishConfig.registry, 'https://registry.npmjs.org/', 'publishConfig must pin the official registry')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(pkg.dsh.client, 'dsh.client must be declared')
  assert.match(pkg.engines.dsh, />=0\.2\.0 <0\.3\.0/, 'engines.dsh must stay 0.2.x')
  // Code/config entries in "files" must always exist. Doc entries are only
  // checked when the doc is actually shipped in this checkout, so a trimmed
  // condition does not fail on a missing doc.
  for (const entry of pkg.files) {
    if (entry.includes('*')) continue
    const isDoc = /\.(md|png|svg)$/.test(entry)
      || entry === 'docs' || entry.startsWith('docs/')
      || entry === 'assets' || entry.startsWith('assets/')
    if (isDoc && !existsSync(join(root, entry))) continue
    assert.ok(existsSync(join(root, entry)), `package.json files lists a missing path: ${entry}`)
  }
})

test('AGENTS.md keeps the judgment rules that code cannot enforce', { skip: !hasDoc('AGENTS.md') && 'AGENTS.md not present in this checkout' }, () => {
  const agents = read('AGENTS.md')
  assert.ok(/不要向用户索要验证码/.test(agents), 'AGENTS.md must keep the never-ask-for-OTP rule')
  assert.ok(/浏览器/.test(agents), 'AGENTS.md must keep the browser-2FA flow rule')
  assert.ok(/明确同意/.test(agents), 'AGENTS.md must keep the push-requires-user-consent rule')
  assert.ok(/镜像（npmmirror）不能发布|不发布 npm 镜像源/.test(agents), 'AGENTS.md must keep the no-mirror-registry rule')
  assert.ok(/npm test` 必须通过/.test(agents), 'AGENTS.md must keep the tests-before-publish rule')
})

test('RELEASING.md routes releases through the script', { skip: !hasDoc('RELEASING.md') && 'RELEASING.md not present in this checkout' }, () => {
  const releasing = read('RELEASING.md')
  assert.ok(releasing.includes('npm run release'), 'RELEASING.md must route releases through scripts/publish-npm.sh')
  assert.ok(!/npm publish(?! )/.test(releasing.replace(/npm run release/g, '')),
    'RELEASING.md should not teach direct non-interactive npm publish')
})

test('CHANGELOG.md newest section matches package.json version and order is descending', () => {
  const changelog = read('CHANGELOG.md')
  const headings = [...changelog.matchAll(/^##\s+(\d+\.\d+\.\d+[^\s]*)/gm)].map((m) => m[1])
  assert.ok(headings.length > 0, 'CHANGELOG.md has no version sections')
  const pkg = JSON.parse(read('package.json'))
  assert.equal(headings[0], pkg.version, 'CHANGELOG.md newest section must match package.json version')
  const cmp = (a, b) => {
    const pa = a.split('.').map(Number)
    const pb = b.split('.').map(Number)
    for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pb[i] - pa[i]
    return 0
  }
  for (let i = 1; i < headings.length; i += 1) {
    assert.ok(cmp(headings[i - 1], headings[i]) <= 0,
      `CHANGELOG.md version order broken at ${headings[i - 1]} above ${headings[i]}`)
  }
})

test('locale meta.detail pointers resolve to real detail docs', () => {
  for (const rel of ['locale/en.json', 'locale/zh.json']) {
    const locale = JSON.parse(read(rel))
    const detail = locale.meta?.detail
    assert.ok(detail, `${rel} must point at its detail doc`)
    if (!hasDoc(detail)) continue // detail doc trimmed from this checkout
    const body = read(detail)
    assert.ok(body.length > 200, `${detail} looks empty`)
  }
})

test('README image links resolve to local assets', () => {
  for (const rel of ['README.md', 'README.zh.md', 'docs/DETAIL.md']) {
    if (!hasDoc(rel)) continue // doc trimmed from this checkout
    const body = read(rel)
    const base = dirname(join(root, rel))
    for (const match of body.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)) {
      assert.ok(!match[1].startsWith('http'), `${rel} uses a remote image: ${match[1]}`)
      assert.ok(existsSync(join(base, match[1])), `${rel} links a missing image: ${match[1]}`)
    }
  }
})

test('AGENTS.md stays a pointer doc, not a second RELEASING.md', { skip: !hasDoc('AGENTS.md') && 'AGENTS.md not present in this checkout' }, () => {
  const agents = read('AGENTS.md')
  const bytes = Buffer.byteLength(agents)
  assert.ok(bytes < 4000,
    `AGENTS.md grew back to ${bytes} bytes; procedural detail belongs in RELEASING.md and scripts/publish-npm.sh`)
  const sh = read('scripts/publish-npm.sh')
  assert.ok(sh.includes('--check'), 'publish-npm.sh must keep the --check preflight mode AGENTS.md references')
})