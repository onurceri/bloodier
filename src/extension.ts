import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import * as vscode from 'vscode'
import { LanguageClient } from 'vscode-languageclient/node'
import { capture, findCompiler, projectRoot, splitArguments } from './compiler'
import { Engine, type Lines } from './engine'
import { isMain, registerCompletion, registerLints, registerReferences, registerRunLens } from './language'
import { registerTests } from './testing'

const OFFICIAL = 'anomalyco.blood'
let client: LanguageClient | undefined
let log: vscode.LogOutputChannel
let status: vscode.LanguageStatusItem

const config = () => vscode.workspace.getConfiguration('bloodier')
const compiler = () => findCompiler(config().get('compilerPath', ''), process.env.PATH, homedir())
const trustedCompiler = () => vscode.workspace.isTrusted ? compiler() : undefined

/** Formats through the engine, and leaves the file alone when that is not safe. */
function formattingProvider(engine: Engine): vscode.DocumentFormattingEditProvider & vscode.DocumentRangeFormattingEditProvider {
  async function edits(doc: vscode.TextDocument, token: vscode.CancellationToken, ranges?: Lines[]) {
    const before = doc.getText()
    const { value: text, error } = await engine.format(before, config().get('printWidth', 100), ranges)
    if (token.isCancellationRequested) return []
    if (text == null) {
      log.warn(`${doc.uri.fsPath}: left unchanged. ${error ?? `It has a syntax error, or uses code Bloodier cannot format safely yet.${ranges ? ' Formatting the whole file may still work.' : ''}`}`)
      vscode.window.setStatusBarMessage('$(warning) Bloodier left this file unchanged', 5000)
      return []
    }
    if (text === before) return []
    return [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(before.length)), text)]
  }
  // A selection that ends at the start of a line does not include that line.
  const lines = (r: vscode.Range): Lines => ({ start: r.start.line, end: r.end.character === 0 && r.end.line > r.start.line ? r.end.line - 1 : r.end.line })
  return {
    provideDocumentFormattingEdits: (doc, _options, token) => edits(doc, token),
    provideDocumentRangeFormattingEdits: (doc, r, _options, token) => edits(doc, token, [lines(r)]),
    provideDocumentRangesFormattingEdits: (doc, rs, _options, token) => edits(doc, token, rs.map(lines)),
  }
}

/** `auto` steps aside once the official extension ships code of its own (today's has highlighting only). */
function serverWanted(): boolean {
  const mode = config().get('languageServer', 'auto')
  if (mode !== 'auto') return mode === 'on'
  return !vscode.extensions.getExtension(OFFICIAL)?.packageJSON.main
}

async function stopServer() {
  const c = client
  client = undefined
  try { await c?.dispose() } catch (e) { log.warn(`stopping the language server: ${e}`) }
}

/** Shows in the language status menu which compiler is in use. */
async function showCompiler(command: string | undefined) {
  status.severity = command ? vscode.LanguageStatusSeverity.Information : vscode.LanguageStatusSeverity.Warning
  status.command = command
    ? { title: 'Restart Server', command: 'bloodier.restartServer' }
    : { title: 'Set Path', command: 'workbench.action.openSettings', arguments: ['bloodier.compilerPath'] }
  status.text = command ? 'Blood' : 'No Blood compiler'
  status.detail = command ?? (vscode.workspace.isTrusted ? 'formatting and highlighting only' : 'this workspace is not trusted')
  if (!command) return
  try {
    const version = /blood (\d\S*)/.exec((await capture(command, ['--version'], homedir())).out)?.[1]
    if (version && status.detail === command) status.text = `Blood ${version}`
  } catch (e) { log.warn(`blood --version: ${e}`) }
}

async function startServer() {
  await stopServer()
  const command = trustedCompiler()
  void showCompiler(command)
  if (!vscode.workspace.isTrusted || !serverWanted()) return
  if (!command) { log.info('No blood compiler found: formatting and highlighting only.'); return }
  const c = new LanguageClient('bloodier', 'Blood Language Server', { command, args: ['lsp'] }, {
    documentSelector: [{ language: 'blood', scheme: 'file' }],
  })
  client = c
  try { await c.start(); log.info(`Started ${command} lsp`) } catch (e) { log.error(`blood lsp did not start: ${e}`) }
}

/** The compiler, or undefined after telling the user what is missing. */
async function requireCompiler(): Promise<string | undefined> {
  if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('Trust this workspace to run the Blood compiler.'); return }
  const command = compiler()
  if (command) return command
  void vscode.window.showErrorMessage('The blood compiler was not found. Install it, or set bloodier.compilerPath.', 'Install Guide', 'Open Settings').then(pick => {
    if (pick === 'Install Guide') void vscode.env.openExternal(vscode.Uri.parse('https://github.com/anomalyco/blood#get-started'))
    if (pick === 'Open Settings') void vscode.commands.executeCommand('workbench.action.openSettings', 'bloodier.compilerPath')
  })
}

const VERBS = ['run', 'test', 'check', 'build', 'lint']

function bloodTask(command: string, args: string[], cwd: string, definition: vscode.TaskDefinition = { type: 'blood', command: args[0] }): vscode.Task {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(cwd)) ?? vscode.TaskScope.Workspace
  const task = new vscode.Task(definition, folder, `blood ${args[0]}`, 'Bloodier', new vscode.ProcessExecution(command, args, { cwd }), ['$blood', '$blood-lint'])
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true }
  if (args[0] === 'check' || args[0] === 'build') task.group = vscode.TaskGroup.Build
  if (args[0] === 'test') task.group = vscode.TaskGroup.Test
  return task
}

async function runInTerminal(args: string[], cwd: string) {
  const command = await requireCompiler()
  if (command) await vscode.tasks.executeTask(bloodTask(command, args, cwd))
}

/** The project of the file being edited, else the first folder. */
function currentProject() {
  const doc = vscode.window.activeTextEditor?.document
  const file = doc?.languageId === 'blood' && doc.uri.scheme === 'file' ? doc.uri.fsPath : undefined
  const folder = (doc && vscode.workspace.getWorkspaceFolder(doc.uri)) ?? vscode.workspace.workspaceFolders?.[0]
  const root = file && projectRoot(file, folder?.uri.fsPath ?? '')
  return { doc, file, root, cwd: root ?? folder?.uri.fsPath }
}

/** `Blood: Check` and friends, for `tasks.json` and for Run Build Task. */
const taskProvider: vscode.TaskProvider = {
  provideTasks() {
    const command = trustedCompiler(), { cwd } = currentProject()
    return command && cwd ? VERBS.map(v => bloodTask(command, [v], cwd)) : []
  },
  resolveTask({ definition }) {
    const command = trustedCompiler(), { cwd } = currentProject()
    if (!command || !cwd || !VERBS.includes(definition.command)) return
    const args = Array.isArray(definition.args) ? definition.args.map(String) : []
    return bloodTask(command, [definition.command, ...args], cwd, definition)
  },
}

async function runVerb(verb: string) {
  const { doc, file, root, cwd } = currentProject()
  if (doc?.isDirty && file && !(await doc.save())) return
  // A file outside any project is a script.
  if (verb === 'run' && file && !root) { await runInTerminal(['run', file], dirname(file)); return }
  if (!cwd) { void vscode.window.showErrorMessage('Open a Blood project folder first.'); return }
  await runInTerminal([verb], cwd)
}

/** Runs one `main`; `args` go to the program itself. */
async function runMain(uri: vscode.Uri, name: string, release = false, args: string[] = []) {
  const doc = await vscode.workspace.openTextDocument(uri)
  if (doc.isDirty && !(await doc.save())) return
  const root = projectRoot(uri.fsPath, vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath ?? '')
  await runInTerminal(['run', ...(release ? ['--release'] : []), root ? name : uri.fsPath, ...(args.length ? ['--', ...args] : [])], root ?? dirname(uri.fsPath))
}

/** Asks for the arguments, starting from the last ones used for this `main`. A key binding can pass them as `typed` instead. */
async function runWithArguments(memory: vscode.Memento, engine: Engine, uri?: vscode.Uri, name?: string, typed?: string) {
  if (!uri || !name) {
    const doc = vscode.window.activeTextEditor?.document
    const main = doc?.languageId === 'blood' && doc.uri.scheme === 'file' ? (await engine.symbols(doc.getText())).find(isMain) : undefined
    if (!doc || !main) { void vscode.window.showInformationMessage('Open the .blood file that has the main function first.'); return }
    uri = doc.uri
    name = main.name
  }
  const key = `arguments:${uri}#${name}`
  const text = typed ?? await vscode.window.showInputBox({
    title: `Run ${name}`, prompt: 'Arguments for the program. Use quotes around spaces.', placeHolder: 'check --json',
    value: memory.get(key, ''), ignoreFocusOut: true,
    validateInput: t => splitArguments(t) ? undefined : 'A quote is not closed.',
  })
  const args = text == null ? undefined : splitArguments(text)
  if (!args) return
  await memory.update(key, text)
  await runMain(uri, name, false, args)
}

export async function activate(context: vscode.ExtensionContext) {
  log = vscode.window.createOutputChannel('Bloodier', { log: true })
  const engine = new Engine(join(context.extensionPath, 'dist'))
  status = vscode.languages.createLanguageStatusItem('bloodier.compiler', { language: 'blood' })
  status.name = 'Blood Compiler'
  const formatter = formattingProvider(engine)
  const options = { engine, log, compiler: trustedCompiler }
  context.subscriptions.push(
    log, engine, status,
    vscode.languages.registerDocumentFormattingEditProvider({ language: 'blood' }, formatter),
    vscode.languages.registerDocumentRangeFormattingEditProvider({ language: 'blood' }, formatter),
    registerLints(options), registerReferences(options), registerCompletion(options), registerRunLens(options),
    vscode.tasks.registerTaskProvider('blood', taskProvider),
    vscode.commands.registerCommand('bloodier.runMain', runMain),
    vscode.commands.registerCommand('bloodier.runWithArguments', (uri?: vscode.Uri, name?: string, typed?: string) => runWithArguments(context.workspaceState, engine, uri, name, typed)),
    ...VERBS.map(v => vscode.commands.registerCommand(`bloodier.${v}`, () => runVerb(v))),
    registerTests({ engine, log, compiler: requireCompiler, runInTerminal }),
    vscode.commands.registerCommand('bloodier.restartServer', startServer),
    vscode.workspace.onDidGrantWorkspaceTrust(startServer),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('bloodier.compilerPath') || e.affectsConfiguration('bloodier.languageServer')) void startServer()
    }),
  )
  void startServer()
}

export const deactivate = stopServer
