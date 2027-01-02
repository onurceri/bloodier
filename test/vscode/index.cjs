// Runs inside VS Code: BLOODIER_PROJECT is a Blood project, BLOODIER_RESULT receives each step's outcome,
// BLOODIER_PART is the group of steps to run. `editor` uses commands that only work in the focused window, so it runs alone.
const vscode = require('vscode'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert')
const until = async (what, f) => { for (let i = 0; i < 60; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 250)) } throw new Error('timed out: ' + what) }
const TESTS = `namespace hello.math

test "adds" {
    let n: u64 = 1 + 2
    assert n == 3
}

test "is wrong" {
    let n: u64 = 2 + 2
    assert n == 5
}

test "stays small" (seed: u64, mut random: std.Tape) {
    let n = random.pick(1000)
    assert n < 500
}

test "says \\"hi\\"" {
    let n: u64 = "a"
    assert n == 1
}
`
exports.run = async () => {
  const step = async (name, f) => {
    let timer, line = 'ok   ' + name
    try { await Promise.race([f(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('took longer than 25 s')), 25_000) })]) } catch (e) { line = 'FAIL ' + name + ': ' + e.message + (vscode.window.state.focused ? '' : ' (the window has no focus)') }
    clearTimeout(timer)
    fs.appendFileSync(process.env.BLOODIER_RESULT, line + '\n')
  }
  const uri = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'hello/main.blood'))
  const doc = await vscode.workspace.openTextDocument(uri)
  const view = await vscode.window.showTextDocument(doc)
  const set = text => view.edit(e => e.replace(new vscode.Range(0, 0, doc.lineCount, 0), text))
  const parts = { editor, language, tests }
  const compiler = () => vscode.workspace.getConfiguration('bloodier').get('compilerPath'), chosen = compiler()
  await parts[process.env.BLOODIER_PART]()
  if (!chosen || compiler() !== chosen) fs.appendFileSync(process.env.BLOODIER_RESULT, `FAIL the compiler changed during the checks: ${chosen} -> ${compiler()}\n`)
  fs.appendFileSync(process.env.BLOODIER_RESULT, 'done\n')

  async function editor() {
  await step('.blood files get the Blood language', async () => assert.equal(doc.languageId, 'blood'))
  await step('Format Document', async () => {
    await set('namespace hello;\npub fn main( ){ let x:u64=1+2; }\n')
    await vscode.commands.executeCommand('editor.action.formatDocument')
    await until('formatted text', () => doc.getText() === 'namespace hello\npub fn main() { let x: u64 = 1 + 2 }\n')
  })
  await step('Format Selection changes only the selected lines', async () => {
    await set('namespace hello\nfn a( ) {}\n\nfn b( ) {}\n')
    view.selection = new vscode.Selection(3, 0, 3, 5)
    await vscode.commands.executeCommand('editor.action.formatSelection')
    await until('one line', () => doc.getText() === 'namespace hello\nfn a( ) {}\n\nfn b() {}\n')
  })
  await step('a file with a syntax error is left alone', async () => {
    await set('namespace hello\nfn f( {\n')
    await vscode.commands.executeCommand('editor.action.formatDocument')
    assert.equal(doc.getText(), 'namespace hello\nfn f( {\n')
  })
  await step('deeply nested code formats', async () => {
    const deep = 'namespace hello\npub fn main() { let x:u64= ' + '('.repeat(100) + '1' + ')'.repeat(100) + ' }\n'
    await set(deep)
    const edits = await vscode.commands.executeCommand('vscode.executeFormatDocumentProvider', uri, { tabSize: 4, insertSpaces: true })
    assert.equal(edits?.length > 0, true)
    await vscode.commands.executeCommand('editor.action.formatDocument')
    await until('spacing fixed', () => doc.getText().includes('let x: u64 = (('))
  })
  await step('compiler errors appear while typing', async () => {
    await set('namespace hello\npub fn main() { let x: u64 = "a" }\n')
    await until('a type error', () => vscode.languages.getDiagnostics(uri).some(d => d.code === 'type_mismatch' || /type_mismatch/.test(d.message)))
  })
  await step('hover comes from the compiler', async () => {
    await set('namespace hello\n/// Says hi.\npub fn greet() -> u64 { 1 }\npub fn main() { let x = greet() }\n')
    await until('hover', async () => (await vscode.commands.executeCommand('vscode.executeHoverProvider', uri, new vscode.Position(3, 26))).some(h => h.contents.some(c => /Says hi/.test(c.value ?? c))))
  })
  await step('Blood: Check runs and succeeds', async () => {
    const done = new Promise(r => vscode.tasks.onDidEndTaskProcess(e => e.execution.task.name === 'blood check' && r(e.exitCode)))
    await vscode.commands.executeCommand('bloodier.check')
    assert.equal(await done, 0)
  })
  }

  async function language() {
  // Lints, references and completion need a project that compiles.
  const MAIN = 'namespace hello\n\n/// Adds.\npub fn add(a: u64, b: u64) -> u64 { a + b }\n\npub struct Point { x: u64 }\n\npub fn main() {\n    let left: u64 = 3\n    let p = Point { x: add(1, 2) }\n    assert "${add(p.x, 1)}" == "4"\n    assert p.x.clone() == 3\n}\n'
  await set(MAIN)
  await doc.save()
  const mathUri = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'hello/use.blood'))
  fs.writeFileSync(mathUri.fsPath, 'namespace hello.use\n\npub fn twice(n: u64) -> u64 { hello.add(n, n) }\n')
  const lints = () => vscode.languages.getDiagnostics(uri).filter(d => d.source === 'blood lint')
  await step('lints appear after saving', async () => {
    await doc.save()
    await until('three lints', () => lints().length === 3)
    assert.deepEqual(lints().map(d => [d.code, d.range.start.line, doc.getText(d.range)]).sort(), [['redundant_self_copy', 11, 'p.x.clone()'], ['unmarked_copy', 5, 'Point'], ['unused_local', 8, 'let left: u64 = 3']])
  })
  await step('find all references: declaration, interpolation and other files, also from a use', async () => {
    await new Promise(r => setTimeout(r, 1000))
    const want = ['main.blood:3', 'main.blood:9', 'main.blood:10', 'use.blood:2'].sort()
    for (const at of [new vscode.Position(3, 8), new vscode.Position(9, 24)]) {
      const got = await until('references', async () => { const r = await vscode.commands.executeCommand('vscode.executeReferenceProvider', uri, at); return r.length && r })
      assert.deepEqual(got.map(l => path.basename(l.uri.fsPath) + ':' + l.range.start.line).sort(), want)
    }
  })
  await step('smart selection expands through AST nodes', async () => {
    const [sel] = await vscode.commands.executeCommand('vscode.executeSelectionRangeProvider', uri, [new vscode.Position(9, 24)])
    const chain = []
    for (let s = sel; s; s = s.parent) chain.push(doc.getText(s.range))
    assert.equal(chain[0], 'add')
    assert.ok(chain.includes('add(1, 2)'))
    assert.ok(chain.some(t => t.startsWith('let p = Point')))
  })
  await step('call hierarchy shows incoming and outgoing calls', async () => {
    const [addItem] = await vscode.commands.executeCommand('vscode.prepareCallHierarchy', uri, new vscode.Position(3, 8))
    assert.equal(addItem.name, 'add')
    const incoming = await vscode.commands.executeCommand('vscode.provideIncomingCalls', addItem)
    assert.deepEqual(incoming.map(c => c.from.name).sort(), ['main', 'twice'])
    const [mainItem] = await vscode.commands.executeCommand('vscode.prepareCallHierarchy', uri, new vscode.Position(7, 8))
    const outgoing = await vscode.commands.executeCommand('vscode.provideOutgoingCalls', mainItem)
    assert.ok(outgoing.some(c => c.to.name === 'add'))
  })
  await step('outgoing calls leave out an unrelated function with the same name as a method', async () => {
    const calls = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'hello/calls.blood'))
    fs.writeFileSync(calls.fsPath, 'namespace hello.calls\n\npub fn len() -> u64 { 0 }\n\npub fn method() -> u64 {\n    let v = [hello.add(1, 2)]\n    v.len()\n}\n\npub fn bare() -> u64 { len() }\n')
    try {
      await vscode.workspace.openTextDocument(calls)
      const to = async line => {
        const [item] = await vscode.commands.executeCommand('vscode.prepareCallHierarchy', calls, new vscode.Position(line, 8))
        return (await vscode.commands.executeCommand('vscode.provideOutgoingCalls', item)).map(c => c.to.name)
      }
      assert.deepEqual(await to(4), ['add'])
      assert.deepEqual(await to(9), ['len'])
    } finally { fs.rmSync(calls.fsPath) }
  })
  await step('outgoing calls include generic calls and trailing blocks', async () => {
    const generic = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'hello/generic.blood'))
    fs.writeFileSync(generic.fsPath, 'namespace hello.generic\n\npub struct Crate { x: u64 }\n\npub fn Crate.make<T>(move x: T) -> T { x }\n\npub fn same<T>(move x: T) -> T { x }\n\npub fn other<T>(move x: T) -> T { x }\n\npub fn with<T>(body: |u64| -> T) -> T { body(1) }\n\npub fn all() -> u64 {\n    let a = same<u64>(1)\n    let b = hello.generic.other<u64>(a)\n    let c = Crate.make<u64>(b)\n    with<u64> { n => n + c }\n}\n')
    try {
      await vscode.workspace.openTextDocument(generic)
      const [item] = await vscode.commands.executeCommand('vscode.prepareCallHierarchy', generic, new vscode.Position(12, 8))
      const calls = await vscode.commands.executeCommand('vscode.provideOutgoingCalls', item)
      assert.deepEqual(calls.map(c => c.to.name).sort(), ['make', 'other', 'same', 'with'])
    } finally { fs.rmSync(generic.fsPath) }
  })
  await step('a script outside a project has Run and no Debug above main', async () => {
    const script = vscode.Uri.file(path.join(path.dirname(process.env.BLOODIER_PROJECT), 'script.blood'))
    fs.writeFileSync(script.fsPath, 'namespace script\npub fn main() {}\n')
    await vscode.workspace.openTextDocument(script)
    const commands = async () => (await vscode.commands.executeCommand('vscode.executeCodeLensProvider', script, 20)).map(l => l.command?.command)
    const got = await until('lenses', async () => { const c = await commands(); return c.includes('bloodier.runMain') && c })
    assert.ok(!got.includes('bloodier.debugMain'))
  })
  await step('LLDB shows str values of a debug build with the shipped summary', async () => {
    const source = path.join(process.env.BLOODIER_PROJECT, 'hello/strs.blood'), program = path.join(path.dirname(process.env.BLOODIER_PROJECT), 'strs')
    fs.writeFileSync(source, 'namespace hello.strs\n\nfn len(a: str, b: str) -> u64 {\n    a.len() + b.len()\n}\n\npub fn main() {\n    let long: str = "a text that is too long to be stored inline"\n    assert len("${long.len()}", long[2..6]) > 0\n}\n')
    try {
      const run = require('node:util').promisify(require('node:child_process').execFile)
      const built = JSON.parse((await run('blood', ['--json', 'build', 'hello.strs.main', '--dev', '--symbols', '-o', program], { cwd: process.env.BLOODIER_PROJECT })).stdout)
      assert.equal(built.ok, true)
      const summary = path.join(vscode.extensions.getExtension('bloodier.bloodier').extensionPath, 'dist/blood_str.py')
      // lldb exits with 1 when `frame variable` has nothing to show.
      const { stdout, stderr } = await run('lldb', ['-b', '-o', `command script import "${summary}"`, '-o', 'breakpoint set -f strs.blood -l 4', '-o', 'run', '-o', 'frame variable', program]).catch(e => e)
      assert.match(stdout, /stop reason = breakpoint/)
      // Blood 0.0.19 gives a debugger no variables.
      if (!/no variable information/.test(stderr)) assert.match(stdout, /a = "43"\n\(str\) b = "text"/)
    } finally { fs.rmSync(source) }
  })
  const lensesNow = () => vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri, 20)
  const referenceLens = (lenses, line) => lenses.find(x => x.command?.command === 'bloodier.showReferences' && x.range.start.line === line)
  await step('references CodeLens counts the uses it opens, and Debug lens appears above main', async () => {
    const lenses = await until('three uses of add', async () => { const l = await lensesNow(); return referenceLens(l, 3)?.command.title === '3 references' && l })
    const { command, arguments: args } = referenceLens(lenses, 3).command
    const opened = await vscode.commands.executeCommand(command, ...args)
    assert.deepEqual(opened.map(l => path.basename(l.uri.fsPath) + ':' + l.range.start.line).sort(), ['main.blood:10', 'main.blood:9', 'use.blood:2'])
    await vscode.commands.executeCommand('closeReferenceSearch')
    assert.ok(lenses.some(x => x.command?.command === 'bloodier.debugMain'))
  })
  await step('references CodeLens does not ask the compiler while typing, and knows no count for a new name', async () => {
    // A compiler that writes down what it was asked.
    const dir = path.dirname(process.env.BLOODIER_PROJECT), log = path.join(dir, 'asked.txt'), wrapper = path.join(dir, 'blood-wrapper')
    const settings = vscode.workspace.getConfiguration('bloodier'), real = settings.get('compilerPath')
    fs.writeFileSync(wrapper, `#!/bin/sh\necho "$@" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 })
    const asked = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(l => l.includes('show --callers')).length : 0
    const pause = () => new Promise(r => setTimeout(r, 1500))
    try {
      await settings.update('compilerPath', wrapper, vscode.ConfigurationTarget.Global)
      await pause()
      await until('a count from the new compiler', async () => referenceLens(await lensesNow(), 3)?.command.title === '3 references' && asked())
      const before = asked()
      await view.edit(e => e.insert(new vscode.Position(1, 0), '\n\n'))
      await view.edit(e => e.insert(new vscode.Position(doc.lineCount, 0), 'pub fn fresh() -> u64 { 1 }\n'))
      const fresh = doc.lineCount - 2
      let lenses = await lensesNow()
      assert.equal(referenceLens(lenses, 5)?.command.title, '3 references')
      assert.ok(!referenceLens(lenses, fresh)?.command.title)
      await pause()
      await lensesNow()
      assert.equal(asked(), before)
      // A change on disk asks again, while the new function is still unsaved.
      fs.appendFileSync(mathUri.fsPath, '\n')
      lenses = await until('asked again', async () => { const l = await lensesNow(); return asked() > before && referenceLens(l, 5)?.command.title === '3 references' && l })
      assert.ok(!referenceLens(lenses, fresh)?.command.title)
      await doc.save()
      await until('the count of the saved function', async () => referenceLens(await lensesNow(), fresh)?.command.title === '0 references')
    } finally {
      await settings.update('compilerPath', real, vscode.ConfigurationTarget.Global)
      await set(MAIN)
      await doc.save()
    }
  })
  const labels = async (at, trigger, resolve) => (await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', uri, at, trigger, resolve)).items
  await step('postfix completion works after an expression dot', async () => {
    await view.edit(e => e.insert(new vscode.Position(11, 0), '    left.\n'))
    const items = await until('postfix items', async () => { const i = await labels(new vscode.Position(11, 9), '.'); return i.some(x => x.label === 'if') && i })
    for (const n of ['if', 'match', 'let', 'return', 'dbg']) assert.ok(items.some(x => x.label === n), n)
    await set(MAIN)
    await doc.save()
  })
  await step('completion knows the project and std, with documentation', async () => {
    await view.edit(e => e.insert(new vscode.Position(11, 0), '    std.json.\n'))
    try {
      const items = await until('std names', async () => { const i = await labels(new vscode.Position(11, 13), '.'); return i.some(x => x.label === 'encode') && i })
      assert.ok(!items.some(x => x.label === 'match'))
      const own = await until('project names', async () => { const i = await labels(new vscode.Position(10, 4), undefined, 5); return i.find(x => x.label === 'add')?.detail && i })
      for (const n of ['add', 'Point', 'std', 'left', 'match']) assert.ok(own.some(x => x.label === n), n)
      const add = own.find(x => x.label === 'add')
      assert.match(add.detail, /^pub fn add\(/)
      assert.match(String(add.documentation?.value), /Adds/)
    } finally {
      await set(MAIN)
      await doc.save()
    }
  })
  await step('quick fixes: mark as unused, and the compiler\'s own fix', async () => {
    await until('three lints', () => lints().length === 3)
    const actions = line => vscode.commands.executeCommand('vscode.executeCodeActionProvider', uri, new vscode.Range(line, 5, line, 8), vscode.CodeActionKind.QuickFix.value)
    const mark = (await actions(8)).find(a => /unused/.test(a.title))
    await vscode.workspace.applyEdit(mark.edit)
    assert.match(doc.lineAt(8).text, /let _left: u64/)
    await doc.save()
    await until('two lints', () => lints().length === 2)
    const at = lints().find(d => d.code === 'redundant_self_copy').range
    const fix = (await vscode.commands.executeCommand('vscode.executeCodeActionProvider', uri, at, vscode.CodeActionKind.QuickFix.value)).find(a => /Apply/.test(a.title))
    await vscode.commands.executeCommand(fix.command.command, ...fix.command.arguments)
    await until('the fixed file', () => /assert p\.x == 3/.test(doc.getText()))
    await until('one lint', () => lints().length === 1)
  })
  fs.rmSync(mathUri.fsPath)
  await step('Run above main runs it', async () => {
    await set('namespace hello\npub fn main() {}\n')
    const lenses = await until('lenses', async () => { const l = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', uri, 5); return l.some(x => x.command?.command === 'bloodier.runMain') && l })
    const lens = lenses.find(x => x.command?.command === 'bloodier.runMain')
    const done = new Promise(r => vscode.tasks.onDidEndTaskProcess(e => e.execution.task.name === 'blood run' && r(e.exitCode)))
    await vscode.commands.executeCommand(lens.command.command, ...lens.command.arguments)
    assert.equal(await done, 0)
  })
  await step('Run with Arguments passes them on and remembers them', async () => {
    await set('namespace hello\npub fn main() -> u8 needs { std.sys.Env } {\n    let a = std.os.args()\n    if a.len() == 2 && a[0] == "x y" && a[1] == "--json" { 7 } else { 99 }\n}\n')
    const runs = []
    const sub = vscode.tasks.onDidEndTaskProcess(e => runs.push([e.execution.task.execution.args, e.exitCode]))
    await vscode.commands.executeCommand('bloodier.runWithArguments', uri, 'hello.main', '"x y" --json')
    await until('the first run', () => runs.length === 1)
    const asked = vscode.commands.executeCommand('bloodier.runWithArguments') // the box starts with the last arguments
    await new Promise(r => setTimeout(r, 1000))
    await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem')
    await asked
    await until('the second run', () => runs.length === 2)
    sub.dispose()
    assert.equal(JSON.stringify(runs), JSON.stringify(Array(2).fill([['run', 'hello.main', '--', 'x y', '--json'], 7])))
  })
  await step('tasks are offered, and an error in a closed file reaches Problems', async () => {
    const tasks = await vscode.tasks.fetchTasks({ type: 'blood' })
    assert.deepEqual(tasks.map(t => t.name).sort(), ['blood build', 'blood check', 'blood lint', 'blood run', 'blood test'])
    const bad = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'hello/bad.blood'))
    fs.writeFileSync(bad.fsPath, 'namespace hello.bad\n\nfn f() -> u64 { "a" }\n')
    await vscode.commands.executeCommand('bloodier.check')
    const [d] = await until('a problem', () => { const l = vscode.languages.getDiagnostics(bad); return l.length && l })
    assert.equal(d.range.start.line, 2)
    fs.rmSync(bad.fsPath)
  })
  }

  async function tests() {
  // Leave a file that compiles, on disk too: the test run reads the project from disk.
  await set('namespace hello\npub fn main() {}\n')
  await doc.save()
  fs.writeFileSync(path.join(process.env.BLOODIER_PROJECT, 'hello/math_tests.blood'), TESTS)
  await new Promise(r => setTimeout(r, 1500)) // the file watcher
  const STATE = { 3: 'passed', 4: 'failed', 6: 'errored' }
  const leaves = r => r.children.length ? r.children.flatMap(leaves) : [r]
  const runAll = async what => {
    const before = vscode.tests.testResults[0]
    await vscode.commands.executeCommand(what)
    const result = await until('test results', () => { const r = vscode.tests.testResults[0]; return r && r !== before && r.completedAt && r })
    return result.results.flatMap(leaves)
  }
  let first
  await step('the Test Explorer runs every test and tells the outcomes apart', async () => {
    first = await runAll('testing.runAll')
    const got = Object.fromEntries(first.map(t => [t.label, STATE[t.taskStates[0].state] ?? t.taskStates[0].state]))
    assert.deepEqual(got, { adds: 'passed', 'is wrong': 'failed', 'stays small': 'failed', 'says "hi"': 'errored' })
  })
  await step('a failure points at the line of the assert', async () => {
    const m = first.find(t => t.label === 'is wrong').taskStates[0].messages[0]
    assert.match(String(m.message.value ?? m.message), /4 != 5/)
    assert.equal(m.location.range.start.line, 9)
    assert.ok(m.location.uri.fsPath.endsWith('math_tests.blood'))
  })
  await step('a test that does not compile shows the compiler error on its line', async () => {
    const m = first.find(t => t.label === 'says "hi"').taskStates[0].messages[0]
    assert.match(String(m.message.value ?? m.message), /type_mismatch/)
    assert.equal(m.location.range.start.line, 18)
  })
  await step('Replay reruns the failing input in the terminal', async () => {
    const file = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'hello/math_tests.blood'))
    const ended = new Promise(r => vscode.tasks.onDidEndTaskProcess(e => e.execution.task.name === 'blood test' && r(e)))
    await vscode.commands.executeCommand('bloodier.replayTest', { id: `${file}#hello.math.stays small` })
    const e = await ended
    assert.equal(e.execution.task.execution.args[1], '--replay')
    assert.equal(e.exitCode, 1)
  })
  await step('Run Tests That Reach This Function runs the tests that call it, also through another', async () => {
    const at = name => path.join(process.env.BLOODIER_PROJECT, 'hello', name)
    fs.writeFileSync(at('reach.blood'), 'namespace hello.reach\n\npub fn low() -> u64 { 1 }\npub fn high() -> u64 { low() }\npub fn lonely() -> u64 { 2 }\n')
    fs.writeFileSync(at('reach_tests.blood'), 'namespace hello.reach\n\ntest "through high" { assert high() == 1 }\ntest "not reaching" { assert lonely() == 2 }\n')
    await new Promise(r => setTimeout(r, 1500))
    const source = await vscode.window.showTextDocument(vscode.Uri.file(at('reach.blood')))
    source.selection = new vscode.Selection(2, 8, 2, 8)
    const got = await runAll('bloodier.testReaching')
    assert.deepEqual(got.map(t => [t.label, STATE[t.taskStates[0].state]]), [['through high', 'passed']])
    for (const name of ['reach.blood', 'reach_tests.blood']) fs.rmSync(at(name))
    await new Promise(r => setTimeout(r, 1500))
  })
  const tests = await vscode.workspace.openTextDocument(path.join(process.env.BLOODIER_PROJECT, 'hello/math_tests.blood'))
  const testEditor = await vscode.window.showTextDocument(tests)
  await step('the test at the cursor runs alone, also right after an edit', async () => {
    await testEditor.edit(e => e.replace(new vscode.Range(9, 0, 9, 17), '    assert n == 4'))
    await tests.save()
    await new Promise(r => setTimeout(r, 1000))
    testEditor.selection = new vscode.Selection(8, 4, 8, 4)
    const got = await runAll('testing.runAtCursor')
    assert.deepEqual(got.map(t => [t.label, STATE[t.taskStates[0].state]]), [['is wrong', 'passed']])
  })
  await step('a file that does not parse fails the run with the reason', async () => {
    await testEditor.edit(e => e.insert(new vscode.Position(tests.lineCount, 0), 'const X: str = "open\n'))
    await tests.save()
    await new Promise(r => setTimeout(r, 1000))
    testEditor.selection = new vscode.Selection(3, 4, 3, 4)
    const [t] = await runAll('testing.runAtCursor')
    assert.equal(STATE[t.taskStates[0].state], 'errored')
    assert.match(String(t.taskStates[0].messages[0].message.value ?? t.taskStates[0].messages[0].message), /unterminated/)
  })
  }
}
