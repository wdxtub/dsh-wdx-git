import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'

/**
 * Load the bundle, capture the controller from the registered Git tab component,
 * and give every RPC a controllable fetch. Only the controller is used here; no
 * component is rendered.
 */
async function loadController(extraControllable = []) {
  const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  let definition = null
  let tabComponent = null
  const pending = {}
  const pendingReject = {}
  let snapshotPrompt = ''
  const controllable = new Set(['aiCommit', 'aiResolve', 'commit', 'discard', 'fetch', 'setCommitPrompt', 'switchBranch', ...extraControllable])

  function json(data) {
    return { json: async () => ({ ok: true, data }) }
  }

  const fetch = (url, options = {}) => {
    const body = JSON.parse(String(options.body || '{}'))
    if (controllable.has(body.op)) {
      return new Promise((resolve, reject) => {
        pending[body.op] = resolve
        pendingReject[body.op] = reject
      })
    }
    if (body.op === 'snapshot') {
      return Promise.resolve(json({
        repo: { isRepo: true, root: '/repo-b', name: 'repo-b', hasRemote: true },
        branches: [], remotes: [], status: null, stashes: [], operation: null,
        user: { name: '', email: '' }, commitPrompt: snapshotPrompt, background: null,
      }))
    }
    if (body.op === 'graph') return Promise.resolve(json({ commits: [], all: true }))
    return Promise.resolve(json({}))
  }

  function createElement(type, props, ...children) {
    const merged = Object.assign({}, props || {})
    if (children.length === 1) merged.children = children[0]
    else if (children.length > 1) merged.children = children
    return { type, props: merged }
  }

  const React = {
    createElement,
    Fragment: Symbol('Fragment'),
    Component: class Component { constructor(props) { this.props = props } },
    useState(value) { return [typeof value === 'function' ? value() : value, function () {}] },
    useEffect() { return function () {} },
    useRef(value) { return { current: value } },
  }

  const ctx = {
    effect(fn) { return fn() },
    get() { return null },
    locale: {
      register() { return function () {} },
      bind() { return function (key) { return key } },
    },
    sidebarRightTabs: { register() { return function () {} } },
    sidebarRight: { openTab() {} },
    slots: {
      inject(name, fn) {
        const registered = fn()
        if (name === 'sidebar.right.pane.tab' && registered && registered.component) {
          tabComponent = registered.component
        }
        return registered
      },
      register(_spec, component) { return { component } },
    },
    sessions: {
      list: { getSnapshot() { return { byId: {} } }, subscribe() { return function () {} } },
    },
  }

  runInNewContext(source, {
    window: { __ModuleLoader__: { load(value) { definition = value } }, localStorage: null },
    React,
    fetch,
    // Toast timers are irrelevant here; stubs keep the test from waiting 6.5s.
    setTimeout() { return 0 },
    clearTimeout() {},
    console,
  })
  assert.ok(definition, 'the bundle registered a module definition')
  const plugin = definition.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })
  plugin.apply(ctx)
  assert.ok(tabComponent, 'the Git tab component was registered')

  const element = tabComponent({ sessionId: 'session-1' })
  function findController(candidate) {
    if (!candidate || typeof candidate !== 'object') return null
    if (candidate.props && candidate.props.controller) return candidate.props.controller
    const children = candidate.props && candidate.props.children
    if (Array.isArray(children)) {
      for (const child of children) {
        const found = findController(child)
        if (found) return found
      }
      return null
    }
    return findController(children)
  }
  const controller = findController(element)
  assert.ok(controller, 'the controller reached GitPanel')
  return {
    controller,
    setSnapshotPrompt(value) { snapshotPrompt = value },
    resolve(op, output) {
      assert.ok(pending[op], `${op} RPC was issued`)
      pending[op]({ json: async () => ({ ok: true, data: output }) })
    },
    reject(op, error) {
      assert.ok(pendingReject[op], `${op} RPC was issued`)
      pendingReject[op](error)
    },
  }
}

function seedRepoA(controller) {
  controller.store.set({
    cwd: '/repo-a',
    sessionId: 'session-1',
    snapshot: {
      repo: { isRepo: true, root: '/repo-a', branch: 'main', hasRemote: true, detached: false },
      status: {
        clean: false,
        staged: [{ path: 'a.txt', status: 'M', x: 'M', y: '.' }],
        unstaged: [], untracked: [], conflicted: [],
      },
      operation: null,
    },
    excluded: [],
    busy: null,
    bgTask: null,
    aiConfig: { provider: '', model: '', effort: 'auto' },
  })
}

test('an AI message generated in repo A is applied when the panel stays there', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  const pending = controller.generateMessage()
  resolve('aiCommit', { subject: 'feat: generated', body: 'why', model: 'fake/cheap', fallback: false, warning: '' })
  await pending

  assert.equal(controller.store.get().cwd, '/repo-a')
  assert.equal(controller.store.get().subject, 'feat: generated')
  assert.equal(controller.store.get().aiGenerating, false)
})

test('an AI message generated in repo A is not applied after switching to repo B', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  const pending = controller.generateMessage()
  controller.attach('/repo-b', 'session-2')
  resolve('aiCommit', { subject: 'leak', body: 'leak body', model: 'fake/cheap', fallback: false, warning: '' })
  await pending

  assert.equal(controller.store.get().cwd, '/repo-b')
  assert.equal(controller.store.get().subject, '')
  assert.equal(controller.store.get().body, '')
  assert.equal(controller.store.get().aiGenerating, false)
})

test('regenerating a message clears the warning and error of the previous run', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)
  controller.store.set({
    aiMessageWarning: '输出被截断', aiFallback: true, error: 'model failed', errorCode: 'ai-unavailable',
  })

  const pending = controller.generateMessage()
  const running = controller.store.get()
  assert.equal(running.aiMessageWarning, '')
  assert.equal(running.aiFallback, false)
  assert.equal(running.error, null)
  assert.equal(running.errorCode, null)

  resolve('aiCommit', {
    subject: 'feat: generated', body: 'why', model: 'fake/cheap', fallback: false, truncated: true, warning: 'cut',
  })
  await pending

  const done = controller.store.get()
  assert.equal(done.aiGenerating, false)
  assert.equal(done.aiMessageWarning, 'commit.truncated')
  assert.equal(done.toastKind, 'warn')
})

test('regenerating a conflict suggestion clears the previous suggestion', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)
  controller.store.set({
    conflict: {
      path: 'a.txt',
      info: { branch: 'main', incoming: 'feature' },
      loading: false,
      suggested: 'the old suggestion',
      delete: false,
      deterministic: false,
      model: 'fake/cheap',
      warning: 'the old warning',
    },
  })

  const pending = controller.aiResolve()
  const running = controller.store.get().conflict
  assert.equal(running.loading, true)
  assert.equal(running.suggested, null)
  assert.equal(running.warning, '')
  assert.equal(running.model, null)

  resolve('aiResolve', { suggested: 'the new suggestion', delete: false, model: 'fake/cheap', warning: '' })
  await pending

  const done = controller.store.get().conflict
  assert.equal(done.loading, false)
  assert.equal(done.suggested, 'the new suggestion')
})

function switchToB(controller, patch) {
  controller.attach('/repo-b', 'session-2')
  controller.store.set(Object.assign({ cwd: '/repo-b', sessionId: 'session-2' }, patch || {}))
}

test('a commit completed in repo A does not clear repo B’s form', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)
  controller.store.set({ subject: 'a message', body: 'a body', pushAfter: false })

  const pending = controller.commit()
  switchToB(controller, {
    subject: 'b draft', body: 'b body', excluded: ['keep.txt'],
    selected: { kind: 'file', group: 'staged', path: 'keep.txt', mode: 'staged' },
  })
  resolve('commit', { hash: 'abc1234', subject: 'a', branch: 'main', output: '' })
  await pending

  assert.equal(controller.store.get().subject, 'b draft')
  assert.equal(controller.store.get().body, 'b body')
  assert.deepEqual(controller.store.get().excluded, ['keep.txt'])
  assert.equal(controller.store.get().selected.path, 'keep.txt')
  assert.equal(controller.store.get().toast, null)
})

test('saving a prompt in repo A does not write into repo B', async () => {
  const { controller, resolve, setSnapshotPrompt } = await loadController()
  seedRepoA(controller)
  setSnapshotPrompt('B PROMPT')
  controller.store.set({ settingsOpen: true })

  const pending = controller.saveSettings({ provider: '', model: '', effort: 'auto' }, 'A PROMPT', true, false)
  controller.attach('/repo-b', 'session-2')
  await new Promise((resolve) => setImmediate(resolve))
  controller.store.set({ settingsOpen: true })
  resolve('setCommitPrompt', { prompt: 'A PROMPT' })
  await pending

  assert.equal(controller.store.get().snapshot.commitPrompt, 'B PROMPT')
  assert.equal(controller.store.get().settingsOpen, true)
})

test('discarding in repo A does not clear repo B’s selection', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  const pending = controller.discard('worktree', { path: 'a.txt' })
  switchToB(controller, {
    excluded: ['keep.txt'],
    selected: { kind: 'file', group: 'staged', path: 'keep.txt', mode: 'staged' },
  })
  resolve('discard', { output: '' })
  await pending

  assert.equal(controller.store.get().selected.path, 'keep.txt')
  assert.deepEqual(controller.store.get().excluded, ['keep.txt'])
  assert.equal(controller.store.get().toast, null)
})

test('a fetch completed in repo A does not update repo B’s fetch time', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)
  controller.store.set({ lastFetchedAt: 111 })

  const pending = controller.fetch()
  switchToB(controller, { lastFetchedAt: 111 })
  resolve('fetch', { output: '', at: 222 })
  await pending

  assert.equal(controller.store.get().lastFetchedAt, 111)
  assert.equal(controller.store.get().toast, null)
})

test('a stale completion does not clear the new repository’s busy state', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  const aiPending = controller.generateMessage()
  switchToB(controller)
  const fetchPending = controller.fetch()
  assert.equal(controller.store.get().busy, 'fetch')

  resolve('aiCommit', { subject: 'leak', body: '', model: 'fake/cheap', fallback: false, warning: '' })
  await aiPending
  assert.equal(controller.store.get().busy, 'fetch')

  resolve('fetch', { output: '', at: 1 })
  await fetchPending
  assert.equal(controller.store.get().busy, null)
})

test('a reply that lands after returning to repo A fills A’s form and keeps another operation busy', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  const aiPending = controller.generateMessage()
  switchToB(controller)
  switchToB(controller)
  controller.attach('/repo-a', 'session-1')
  controller.store.set({ cwd: '/repo-a', sessionId: 'session-1' })

  const fetchPending = controller.fetch()
  assert.equal(controller.store.get().busy, 'fetch')

  resolve('aiCommit', { subject: 'back in A', body: 'why', model: 'fake/cheap', fallback: false, warning: '' })
  await aiPending
  assert.equal(controller.store.get().busy, 'fetch')
  assert.equal(controller.store.get().subject, 'back in A')
  assert.equal(controller.store.get().aiGenerating, false)

  resolve('fetch', { output: '', at: 1 })
  await fetchPending
  assert.equal(controller.store.get().busy, null)
})

test('a message generated while the panel is on repo B is kept for repo A', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  const pending = controller.generateMessage()
  controller.attach('/repo-b', 'session-2')
  assert.equal(controller.store.get().cwd, '/repo-b')
  assert.equal(controller.store.get().aiGenerating, false)

  resolve('aiCommit', { subject: 'feat: for A', body: 'A body', model: 'fake/cheap', fallback: false, warning: '' })
  await pending
  assert.equal(controller.store.get().subject, '')
  assert.equal(controller.store.get().body, '')

  controller.attach('/repo-a', 'session-1')
  const back = controller.store.get()
  assert.equal(back.cwd, '/repo-a')
  assert.equal(back.subject, 'feat: for A')
  assert.equal(back.body, 'A body')
  assert.equal(back.aiModel, 'fake/cheap')
  assert.equal(back.aiGenerating, false)
})

test('the form keeps showing progress when the panel leaves and returns mid-run', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  const pending = controller.generateMessage()
  controller.attach('/repo-b', 'session-2')
  controller.attach('/repo-a', 'session-1')
  assert.equal(controller.store.get().aiGenerating, true)

  resolve('aiCommit', { subject: 'late', body: '', model: 'fake/cheap', fallback: false, warning: '' })
  await pending
  assert.equal(controller.store.get().aiGenerating, false)
  assert.equal(controller.store.get().subject, 'late')
})

test('a commit waits for a message that is still generating', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)
  controller.setSubject('typed by hand')

  await controller.generateMessage()
  assert.equal(controller.store.get().replacePrompt, true, 'a hand-written message is not replaced without confirmation')
  assert.equal(controller.store.get().aiGenerating, false)
  const pending = controller.confirmReplaceAndGenerate()
  assert.equal(controller.store.get().aiGenerating, true)
  await controller.commit()
  assert.equal(controller.store.get().subject, 'typed by hand')

  resolve('aiCommit', { subject: 'from the model', body: '', model: 'fake/cheap', fallback: false, warning: '' })
  await pending
  assert.equal(controller.store.get().subject, 'from the model')
  assert.equal(controller.store.get().aiGenerating, false)
})

test('typed commit drafts survive switching repositories and sessions', async () => {
  const { controller } = await loadController()
  seedRepoA(controller)
  controller.setSubject('hand-written subject')
  controller.setBody('hand-written body')
  controller.setAiHint('focus on the parser')
  assert.equal(controller.store.get().messageEdited, true)

  controller.attach('/repo-b', 'session-2')
  assert.equal(controller.store.get().subject, '')

  controller.attach('/repo-a', 'session-1')
  assert.equal(controller.store.get().subject, 'hand-written subject')
  assert.equal(controller.store.get().body, 'hand-written body')
  assert.equal(controller.store.get().aiHint, 'focus on the parser')
  assert.equal(controller.store.get().messageEdited, true)

  controller.attach('/repo-a', 'session-3')
  assert.equal(controller.store.get().subject, '')
})

test('a hand-edited message is only replaced after confirmation, and can be undone', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)
  controller.setSubject('my title')
  controller.setBody('my body')

  await controller.generateMessage()
  assert.equal(controller.store.get().replacePrompt, true)
  assert.equal(controller.store.get().subject, 'my title')
  assert.equal(controller.store.get().body, 'my body')

  controller.cancelReplacePrompt()
  assert.equal(controller.store.get().replacePrompt, false)
  assert.equal(controller.store.get().subject, 'my title')

  await controller.generateMessage()
  const pending = controller.confirmReplaceAndGenerate()
  assert.equal(controller.store.get().replacePrompt, false)
  assert.equal(controller.store.get().aiGenerating, true)
  resolve('aiCommit', { subject: 'ai title', body: 'ai body', model: 'fake/cheap', fallback: false, warning: '' })
  await pending

  let state = controller.store.get()
  assert.equal(state.subject, 'ai title')
  assert.equal(state.body, 'ai body')
  assert.equal(state.messageEditing, false)
  assert.equal(state.aiReplaceUndo.subject, 'my title')
  assert.equal(state.aiReplaceUndo.body, 'my body')

  controller.undoAiReplace()
  state = controller.store.get()
  assert.equal(state.subject, 'my title')
  assert.equal(state.body, 'my body')
  assert.equal(state.messageEditing, true)
  assert.equal(state.aiReplaceUndo, null)
})

test('an untouched generated preview can be regenerated without a replace prompt', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)

  let pending = controller.generateMessage()
  resolve('aiCommit', { subject: 'first', body: 'first body', model: 'fake/cheap', fallback: false, warning: '' })
  await pending
  assert.equal(controller.store.get().messageEdited, false)
  assert.equal(controller.store.get().messageEditing, false)

  pending = controller.generateMessage()
  assert.equal(controller.store.get().replacePrompt, false)
  assert.equal(controller.store.get().aiGenerating, true)
  resolve('aiCommit', { subject: 'second', body: 'second body', model: 'fake/cheap', fallback: false, warning: '' })
  await pending
  assert.equal(controller.store.get().subject, 'second')
})

test('replacement undo and edit mode survive switching repositories', async () => {
  const { controller, resolve } = await loadController()
  seedRepoA(controller)
  controller.setSubject('my title')
  controller.setBody('my body')

  await controller.generateMessage()
  const pending = controller.confirmReplaceAndGenerate()
  resolve('aiCommit', { subject: 'ai title', body: 'ai body', model: 'fake/cheap', fallback: false, warning: '' })
  await pending

  controller.attach('/repo-b', 'session-2')
  controller.attach('/repo-a', 'session-1')
  let state = controller.store.get()
  assert.equal(state.subject, 'ai title')
  assert.equal(state.aiReplaceUndo.subject, 'my title')
  assert.equal(state.aiReplaceUndo.body, 'my body')

  controller.startEditing()
  assert.equal(controller.store.get().messageEditing, true)
  assert.ok(controller.store.get().aiReplaceUndo, 'editing alone does not discard the pending undo')
  controller.undoAiReplace()
  state = controller.store.get()
  assert.equal(state.subject, 'my title')
  assert.equal(state.body, 'my body')
  assert.equal(state.messageEditing, true)
  assert.equal(state.aiReplaceUndo, null)
})

test('selecting a file keeps the Changes list active and tracks the visible order', async () => {
  const { controller } = await loadController()
  seedRepoA(controller)
  controller.store.set({
    activeTab: 'changes',
    snapshot: {
      repo: { isRepo: true, root: '/repo-a', branch: 'main', hasRemote: true, detached: false },
      status: {
        clean: false,
        staged: [
          { path: 'a.txt', status: 'M', x: 'M', y: '.' },
          { path: 'b.txt', status: 'M', x: 'M', y: '.' },
        ],
        unstaged: [], untracked: [], conflicted: [],
      },
      operation: null,
    },
  })

  await controller.selectFile('staged', { path: 'a.txt' })
  let state = controller.store.get()
  assert.equal(state.activeTab, 'changes')
  assert.equal(state.selected.origin, 'changes')
  assert.equal(state.selected.path, 'a.txt')

  await controller.selectRelativeFile(1)
  state = controller.store.get()
  assert.equal(state.activeTab, 'changes')
  assert.equal(state.selected.path, 'b.txt')

  await controller.selectRelativeFile(-1)
  assert.equal(controller.store.get().selected.path, 'a.txt')

  controller.setTab('commit')
  assert.equal(controller.store.get().activeTab, 'commit')
  assert.equal(controller.store.get().selected, null)
  controller.setTab('changes')
  assert.equal(controller.store.get().selected, null, 'returning to a list tab shows the list, never a stale detail overlay')

  controller.clearSelection()
  assert.equal(controller.store.get().selected, null)
  assert.equal(controller.store.get().activeTab, 'changes')
})

test('a failed diff does not surface after leaving its detail', async () => {
  const { controller, reject } = await loadController(['diff'])
  seedRepoA(controller)
  controller.setTab('changes')

  let pending = controller.selectFile('staged', { path: 'a.txt' })
  controller.setTab('history')
  assert.equal(controller.store.get().diffLoading, false)
  reject('diff', new Error('old diff failed'))
  await pending
  assert.equal(controller.store.get().error, null)
  assert.equal(controller.store.get().diffLoading, false)

  controller.setTab('changes')
  pending = controller.selectFile('staged', { path: 'a.txt' })
  controller.clearSelection()
  assert.equal(controller.store.get().diffLoading, false)
  reject('diff', new Error('closed diff failed'))
  await pending
  assert.equal(controller.store.get().error, null)
  assert.equal(controller.store.get().diffLoading, false)
})

test('selecting a commit opens its detail inside History, not a separate Diff tab', async () => {
  const { controller } = await loadController()
  seedRepoA(controller)
  controller.setTab('history')

  await controller.selectCommit({ full: 'abcdef1234567890', short: 'abcdef1' })
  const state = controller.store.get()
  assert.equal(state.activeTab, 'history')
  assert.equal(state.selected.kind, 'commit')
  assert.equal(state.selected.origin, 'history')
})
