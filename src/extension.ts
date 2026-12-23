import { homedir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import * as vscode from 'vscode'
import { LanguageClient } from 'vscode-languageclient/node'
import { findCompiler, projectRoot } from './compiler'

const FORMAT_TIMEOUT_MS = 20_000
const OFFICIAL = 'anomalyco.blood'
let client: LanguageClient | undefined
let log: vscode.LogOutputChannel

const config = () => vscode.workspace.getConfiguration('bloodier')
const compiler = () => findCompiler(config().get('compilerPath', ''), process.env.PATH, homedir())

type Reply = { id: number; text?: string | null; error?: string }

/** Owns the formatting thread; a crashed thread is replaced on the next request. */
class Formatter implements vscode.DocumentFormattingEditProvider, vscode.Disposable {
  private worker: Worker | undefined
  private waiting = new Map<number, (r: Reply) => void>()
  private nextId = 0
  constructor(private dist: string) {}

  private start(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(join(this.dist, 'worker.mjs'), {
      workerData: { runtime: join(this.dist, 'web-tree-sitter.wasm'), grammar: join(this.dist, 'tree-sitter-blood.wasm') },
      resourceLimits: { stackSizeMb: 32 },
    })
    const fail = (error: string) => {
      if (this.worker !== worker) return
      this.worker = undefined
      for (const [id, done] of this.waiting) done({ id, error })
      this.waiting.clear()
    }
    worker.on('message', (r: Reply) => { this.waiting.get(r.id)?.(r); this.waiting.delete(r.id) })
    worker.on('error', e => fail(String(e)))
    worker.on('exit', () => fail('the formatter stopped'))
    return (this.worker = worker)
  }

  async provideDocumentFormattingEdits(doc: vscode.TextDocument, _o: vscode.FormattingOptions, token: vscode.CancellationToken) {
    const before = doc.getText()
    const id = this.nextId++
    let timer: NodeJS.Timeout | undefined
    const reply = await new Promise<Reply>(done => {
      this.waiting.set(id, done)
      timer = setTimeout(() => {
        done({ id, error: 'Formatting took too long.' })
        this.dispose() // the next request starts a fresh thread
      }, FORMAT_TIMEOUT_MS)
      this.start().postMessage({ id, text: before, printWidth: config().get('printWidth', 100) })
    })
    clearTimeout(timer)
    if (token.isCancellationRequested) return []
    if (reply.text == null) {
      log.warn(`${doc.uri.fsPath}: left unchanged. ${reply.error ?? 'It has a syntax error, or uses code Bloodier cannot format safely yet.'}`)
      vscode.window.setStatusBarMessage('$(warning) Bloodier left this file unchanged', 5000)
      return []
    }
    if (reply.text === before) return []
    return [vscode.TextEdit.replace(new vscode.Range(doc.positionAt(0), doc.positionAt(before.length)), reply.text)]
  }

  dispose() {
    const worker = this.worker
    this.worker = undefined
    for (const [id, done] of this.waiting) done({ id, error: 'The formatter was stopped.' })
    this.waiting.clear()
    void worker?.terminate()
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

async function runVerb(verb: string) {
  if (!vscode.workspace.isTrusted) { void vscode.window.showWarningMessage('Trust this workspace to run the Blood compiler.'); return }
  const command = compiler()
  if (!command) {
    const pick = await vscode.window.showErrorMessage('The blood compiler was not found. Install it, or set bloodier.compilerPath.', 'Install Guide', 'Open Settings')
    if (pick === 'Install Guide') void vscode.env.openExternal(vscode.Uri.parse('https://github.com/anomalyco/blood#get-started'))
    if (pick === 'Open Settings') void vscode.commands.executeCommand('workbench.action.openSettings', 'bloodier.compilerPath')
    return
  }
  const doc = vscode.window.activeTextEditor?.document
  const file = doc?.languageId === 'blood' && doc.uri.scheme === 'file' ? doc.uri.fsPath : undefined
  const folder = (doc && vscode.workspace.getWorkspaceFolder(doc.uri)) ?? vscode.workspace.workspaceFolders?.[0]
  const cwd = (file && projectRoot(file, folder?.uri.fsPath ?? '')) ?? folder?.uri.fsPath
  if (!cwd) { void vscode.window.showErrorMessage('Open a Blood project folder first.'); return }
  if (doc?.isDirty && !(await doc.save())) return
  const task = new vscode.Task({ type: 'process', verb }, folder ?? vscode.TaskScope.Workspace, `blood ${verb}`, 'Bloodier', new vscode.ProcessExecution(command, [verb], { cwd }))
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true }
  await vscode.tasks.executeTask(task)
}

export async function activate(context: vscode.ExtensionContext) {
  log = vscode.window.createOutputChannel('Bloodier', { log: true })
  const formatter = new Formatter(join(context.extensionPath, 'dist'))
  context.subscriptions.push(
    log, formatter,
    vscode.languages.registerDocumentFormattingEditProvider({ language: 'blood' }, formatter),
    ...['run', 'test', 'check', 'build', 'lint'].map(v => vscode.commands.registerCommand(`bloodier.${v}`, () => runVerb(v))),
    vscode.commands.registerCommand('bloodier.restartServer', startServer),
    vscode.workspace.onDidGrantWorkspaceTrust(startServer),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('bloodier.compilerPath') || e.affectsConfiguration('bloodier.languageServer')) void startServer()
    }),
  )
  void startServer()
}

export const deactivate = stopServer
