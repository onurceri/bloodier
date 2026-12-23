import { homedir } from 'node:os'
import { join } from 'node:path'
import * as vscode from 'vscode'
import { LanguageClient } from 'vscode-languageclient/node'
import { findCompiler, projectRoot } from './compiler'
import { Engine } from './engine'
import { registerTests } from './testing'

const OFFICIAL = 'anomalyco.blood'
let client: LanguageClient | undefined
let log: vscode.LogOutputChannel

const config = () => vscode.workspace.getConfiguration('bloodier')
const compiler = () => findCompiler(config().get('compilerPath', ''), process.env.PATH, homedir())

/** Formats through the engine, and leaves the file alone when that is not safe. */
function formattingProvider(engine: Engine): vscode.DocumentFormattingEditProvider {
  return {
    async provideDocumentFormattingEdits(doc, _options, token) {
      const before = doc.getText()
      const { value: text, error } = await engine.format(before, config().get('printWidth', 100))
      if (token.isCancellationRequested) return []
      if (text == null) {
        log.warn(`${doc.uri.fsPath}: left unchanged. ${error ?? 'It has a syntax error, or uses code Bloodier cannot format safely yet.'}`)
        vscode.window.setStatusBarMessage('$(warning) Bloodier left this file unchanged', 5000)
        return []
      }
      if (text === before) return []
      return [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(before.length)), text)]
    },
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

async function startServer() {
  await stopServer()
  if (!vscode.workspace.isTrusted || !serverWanted()) return
  const command = compiler()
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

async function runInTerminal(args: string[], cwd: string) {
  const command = await requireCompiler()
  if (!command) return
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(cwd)) ?? vscode.TaskScope.Workspace
  const task = new vscode.Task({ type: 'process', args }, folder, `blood ${args[0]}`, 'Bloodier', new vscode.ProcessExecution(command, args, { cwd }))
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true }
  await vscode.tasks.executeTask(task)
}

async function runVerb(verb: string) {
  const doc = vscode.window.activeTextEditor?.document
  const file = doc?.languageId === 'blood' && doc.uri.scheme === 'file' ? doc.uri.fsPath : undefined
  const folder = (doc && vscode.workspace.getWorkspaceFolder(doc.uri)) ?? vscode.workspace.workspaceFolders?.[0]
  const cwd = (file && projectRoot(file, folder?.uri.fsPath ?? '')) ?? folder?.uri.fsPath
  if (!cwd) { void vscode.window.showErrorMessage('Open a Blood project folder first.'); return }
  if (doc?.isDirty && !(await doc.save())) return
  await runInTerminal([verb], cwd)
}

export async function activate(context: vscode.ExtensionContext) {
  log = vscode.window.createOutputChannel('Bloodier', { log: true })
  const engine = new Engine(join(context.extensionPath, 'dist'))
  context.subscriptions.push(
    log, engine,
    vscode.languages.registerDocumentFormattingEditProvider({ language: 'blood' }, formattingProvider(engine)),
    ...['run', 'test', 'check', 'build', 'lint'].map(v => vscode.commands.registerCommand(`bloodier.${v}`, () => runVerb(v))),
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
