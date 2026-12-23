// Runs inside VS Code: BLOODIER_PROJECT is a Blood project, BLOODIER_RESULT receives the outcome.
const vscode = require('vscode'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert')
const until = async (what, f) => { for (let i = 0; i < 80; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 250)) } throw new Error('timed out: ' + what) }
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
  const out = [], step = async (name, f) => { try { await f(); out.push('ok   ' + name) } catch (e) { out.push('FAIL ' + name + ': ' + e.message) } }
  const uri = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'hello/main.blood'))
  const doc = await vscode.workspace.openTextDocument(uri)
  const editor = await vscode.window.showTextDocument(doc)
  const set = text => editor.edit(e => e.replace(new vscode.Range(0, 0, doc.lineCount, 0), text))
  await step('.blood files get the Blood language', async () => assert.equal(doc.languageId, 'blood'))
  await step('Format Document', async () => {
    await set('namespace hello;\npub fn main( ){ let x:u64=1+2; }\n')
    await vscode.commands.executeCommand('editor.action.formatDocument')
    await until('formatted text', () => doc.getText() === 'namespace hello\npub fn main() { let x: u64 = 1 + 2 }\n')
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
  fs.writeFileSync(process.env.BLOODIER_RESULT, out.join('\n') + '\n')
}
