import { sep } from 'node:path'
import * as vscode from 'vscode'
import { capture, locate, outermostRoot, projectRoot } from './compiler'
import type { Engine } from './engine'
import { functionAt, location, readListing, readReport, type Report, type TestResult } from './report'

type Data = { name: string; root: string; random: boolean }
type Options = {
  engine: Engine
  log: vscode.LogOutputChannel
  /** The compiler, or undefined after telling the user what is missing. */
  compiler: () => Promise<string | undefined>
  /** What to add to the environment of the compiler in this project. */
  env: (root: string) => Promise<Record<string, string> | undefined>
  runInTerminal: (args: string[], cwd: string) => Promise<void>
}
const FILES = '**/*.blood'
const IGNORED = '**/{.blood,node_modules}/**'
const MAX_NAMES = 200 // keeps the command line short

export function registerTests({ engine, log, compiler, env, runInTerminal }: Options): vscode.Disposable {
  const controller = vscode.tests.createTestController('bloodier', 'Blood')
  const data = new WeakMap<vscode.TestItem, Data>()
  const replays = new Map<string, { args: string[]; cwd: string }>()
  const latest = new Map<string, number>()

  /** Reads one file's tests; the newest read of a file wins. */
  async function refresh(uri: vscode.Uri, text?: string) {
    const id = uri.toString(), turn = (latest.get(id) ?? 0) + 1
    latest.set(id, turn)
    try { text ??= new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)) } catch { controller.items.delete(id); return }
    const folder = vscode.workspace.getWorkspaceFolder(uri)
    const root = folder && projectRoot(uri.fsPath, folder.uri.fsPath)
    if (!root || !/^\s*test\b/m.test(text)) { if (latest.get(id) === turn) controller.items.delete(id); return }
    const { value: found, error } = await engine.findTests(text)
    if (latest.get(id) !== turn) return
    if (!found) { log.warn(`${uri.fsPath}: could not look for tests. ${error}`); return }
    if (!found.length) { controller.items.delete(id); return }
    const file = controller.items.get(id) ?? controller.createTestItem(id, vscode.workspace.asRelativePath(uri, false), uri)
    file.children.replace(found.map(t => {
      const item = file.children.get(`${id}#${t.id}`) ?? controller.createTestItem(`${id}#${t.id}`, t.name, uri)
      item.range = new vscode.Range(t.line, 0, t.endLine, 0)
      data.set(item, { name: t.id, root, random: t.random })
      return item
    }))
    controller.items.add(file)
  }

  let scan: Promise<void> | undefined
  const scanAll = () => scan ??= (async () => {
    const files = await vscode.workspace.findFiles(FILES, IGNORED)
    const next = async () => { for (let f = files.pop(); f; f = files.pop()) await refresh(f) }
    await Promise.all(Array.from({ length: 8 }, next))
  })().finally(() => { scan = undefined })
  controller.resolveHandler = async item => { if (!item) await scanAll() }
  controller.refreshHandler = scanAll

  function resolve(path: string, root: string): vscode.Uri | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root))
    const file = locate(path, root, folder?.uri.fsPath ?? root)
    return file ? vscode.Uri.file(file) : undefined
  }

  function show(run: vscode.TestRun, item: vscode.TestItem, r: TestResult, root: string) {
    if (r.output) run.appendOutput(r.output.replace(/\r?\n/g, '\r\n') + '\r\n', undefined, item)
    replays.delete(item.id)
    if (r.outcome === 'passed') { run.passed(item); return }
    const message = new vscode.TestMessage(r.message)
    const uri = r.at && resolve(r.at.path, root)
    if (r.at && uri) message.location = new vscode.Location(uri, new vscode.Position(r.at.line - 1, 0))
    else if (item.uri && item.range) message.location = new vscode.Location(item.uri, item.range.start)
    if (r.replay) replays.set(item.id, { args: ['test', '--replay', r.replay, ...(r.engine ? ['--engine', r.engine] : [])], cwd: root })
    if (r.outcome === 'errored') run.errored(item, message)
    else run.failed(item, message)
  }

  async function runTests(request: vscode.TestRunRequest, token: vscode.CancellationToken, flags: string[] = [], wanted = (_: Data) => true) {
    const command = await compiler()
    if (!command) return
    if (!request.include) await scanAll()
    const excluded = new Set(request.exclude)
    const byRoot = new Map<string, Map<string, vscode.TestItem>>()
    const add = (item: vscode.TestItem) => {
      if (excluded.has(item)) return
      const d = data.get(item)
      if (!d) { item.children.forEach(add); return }
      if (!wanted(d)) return
      if (!byRoot.has(d.root)) byRoot.set(d.root, new Map())
      byRoot.get(d.root)!.set(d.name, item)
    }
    if (request.include) request.include.forEach(add)
    else controller.items.forEach(add)

    if (!byRoot.size) { void vscode.window.showInformationMessage('None of these tests can run this way: fuzzing needs a test that takes random input.'); return }
    const abort = new AbortController()
    const run = controller.createTestRun(request)
    // The run has its own token: a run started by a command has no other way to be stopped from the Testing view.
    const stops = [token, run.token].map(t => t.onCancellationRequested(() => abort.abort()))
    for (const items of byRoot.values()) for (const item of items.values()) run.enqueued(item)
    try {
      for (const [root, items] of byRoot) {
        const names = [...items.keys()]
        for (let i = 0; i < names.length && !abort.signal.aborted; i += MAX_NAMES) {
          const batch = names.slice(i, i + MAX_NAMES)
          for (const n of batch) run.started(items.get(n)!)
          let report: Report | undefined, trouble = ''
          try {
            const { out, err } = await capture(command, ['--json', 'test', ...flags, ...batch], root, abort.signal, await env(root))
            report = readReport(out)
            trouble = (report?.problems.join('\n\n') || err || out).trim()
          } catch (e) { trouble = String(e) }
          if (abort.signal.aborted) break
          const seen = new Set<string>()
          for (const r of report?.results ?? []) {
            const item = items.get(r.name)
            if (item) { seen.add(r.name); show(run, item, r, root) }
          }
          const missing = batch.filter(n => !seen.has(n))
          if (missing.length) {
            const text = trouble || 'The compiler reported no result for this test.'
            run.appendOutput(text.replace(/\r?\n/g, '\r\n') + '\r\n')
            for (const name of missing) show(run, items.get(name)!, { name, outcome: 'errored', message: text, output: '', at: location(text) }, root)
          }
        }
      }
    } finally {
      stops.forEach(s => s.dispose())
      run.end()
      void vscode.commands.executeCommand('setContext', 'bloodier.replayable', [...replays.keys()])
    }
  }
  const profile = controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, (r, t) => runTests(r, t), true)
  controller.createRunProfile('Run (Release)', vscode.TestRunProfileKind.Run, (r, t) => runTests(r, t, ['--release']))
  controller.createRunProfile('Fuzz for 10 Seconds per Test', vscode.TestRunProfileKind.Run, (r, t) => runTests(r, t, ['--fuzz', '10s'], d => d.random))

  /** Runs the tests that call the function at the cursor, directly or through other functions. */
  async function testReaching() {
    const editor = vscode.window.activeTextEditor, doc = editor?.document
    const fn = doc?.languageId === 'blood' && doc.uri.scheme === 'file' ? functionAt(await engine.symbols(doc.getText()), editor!.selection.active.line) : undefined
    if (!doc || !fn) { void vscode.window.showInformationMessage('Put the cursor in a function of a .blood file. Methods inside an impl block are not supported.'); return }
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri)?.uri.fsPath
    const root = folder && projectRoot(doc.uri.fsPath, folder)
    if (!root) { void vscode.window.showInformationMessage('Open the folder of the Blood project first.'); return }
    const command = await compiler()
    if (!command || doc.isDirty && !(await doc.save())) return
    const found = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Finding tests that reach ${fn.name}`, cancellable: true }, async (_, token) => {
      const abort = new AbortController()
      token.onCancellationRequested(() => abort.abort())
      let out = '', err = ''
      // --all-reaching: without it the compiler refuses a list of more than 500 tests.
      try { ({ out, err } = await capture(command, ['--json', 'test', '--list', '--all-reaching', fn.name], root, abort.signal, await env(root))) } catch (e) { err = String(e) }
      if (token.isCancellationRequested) return
      await scanAll()
      return readListing(out) ?? { names: [], problems: [(err || out).trim() || 'The compiler printed nothing.'] }
    })
    if (!found) return
    const problem = found.problems.join('\n\n')
    if (problem) log.warn(`blood test --list ${fn.name}: ${problem}`)
    const why = problem.split('\n', 1)[0]
    if (!found.names.length) {
      if (problem) void vscode.window.showWarningMessage(`Could not find the tests that reach ${fn.name}: ${why}`)
      else void vscode.window.showInformationMessage(`No test reaches ${fn.name}.`)
      return
    }
    // Other projects in the folder may use the same names.
    const top = outermostRoot(root, folder), names = new Set(found.names), items: vscode.TestItem[] = []
    controller.items.forEach(file => file.children.forEach(item => {
      const d = data.get(item)
      if (d && names.has(d.name) && (d.root === top || d.root.startsWith(top + sep))) items.push(item)
    }))
    const missing = names.size - new Set(items.map(i => data.get(i)!.name)).size
    if (problem) void vscode.window.showWarningMessage(`Some tests that reach ${fn.name} may be missing: ${why}`)
    if (missing) void vscode.window.showWarningMessage(`${missing} of the tests that reach ${fn.name} are not in the Test Explorer, so they do not run.`)
    if (!items.length) return
    const cancel = new vscode.CancellationTokenSource()
    try { await runTests(new vscode.TestRunRequest(items, undefined, profile), cancel.token) } finally { cancel.dispose() }
  }

  const timers = new Map<string, NodeJS.Timeout>()
  const watcher = vscode.workspace.createFileSystemWatcher(FILES)
  const ignored = (uri: vscode.Uri) => /[\\/](\.blood|node_modules)[\\/]/.test(uri.fsPath)
  const onDisk = (uri: vscode.Uri) => { if (!ignored(uri)) void refresh(uri) }
  const isBlood = (d: vscode.TextDocument) => d.languageId === 'blood' && d.uri.scheme === 'file' && !ignored(d.uri)
  for (const d of vscode.workspace.textDocuments) if (isBlood(d)) void refresh(d.uri, d.getText())
  return vscode.Disposable.from(
    controller, watcher,
    watcher.onDidCreate(onDisk), watcher.onDidChange(onDisk),
    watcher.onDidDelete(uri => { latest.set(uri.toString(), (latest.get(uri.toString()) ?? 0) + 1); controller.items.delete(uri.toString()) }),
    vscode.workspace.onDidOpenTextDocument(d => { if (isBlood(d)) void refresh(d.uri, d.getText()) }),
    vscode.workspace.onDidChangeTextDocument(({ document: d }) => {
      if (!isBlood(d)) return
      const id = d.uri.toString()
      clearTimeout(timers.get(id))
      timers.set(id, setTimeout(() => { timers.delete(id); void refresh(d.uri, d.getText()) }, 300))
    }),
    vscode.commands.registerCommand('bloodier.replayTest', async (item?: vscode.TestItem) => {
      const r = item && replays.get(item.id)
      if (r) await runInTerminal(r.args, r.cwd)
      else void vscode.window.showInformationMessage('Replay works on a failed test that takes random input. Run the test first.')
    }),
    vscode.commands.registerCommand('bloodier.testReaching', testReaching),
    { dispose: () => timers.forEach(t => clearTimeout(t)) },
  )
}
