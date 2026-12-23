// Runs inside VS Code: BLOODIER_PROJECT is a Blood project, BLOODIER_RESULT receives the outcome.
const vscode = require('vscode'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert')
const until = async (what, f) => { for (let i = 0; i < 80; i++) { const v = await f(); if (v) return v; await new Promise(r => setTimeout(r, 250)) } throw new Error('timed out: ' + what) }
exports.run = async () => {
  const out = [], step = async (name, f) => { try { await f(); out.push('ok   ' + name) } catch (e) { out.push('FAIL ' + name + ': ' + e.message) } }
  const uri = vscode.Uri.file(path.join(process.env.BLOODIER_PROJECT, 'main.blood'))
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
  fs.writeFileSync(process.env.BLOODIER_RESULT, out.join('\n') + '\n')
}
