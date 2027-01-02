import { mkdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import * as vscode from 'vscode'
import { LanguageClient } from 'vscode-languageclient/node'
import { capture, findCompiler, otherCompiler, pinRoot, projectRoot, splitArguments } from './compiler'
import { buildFailure, debugArguments, debugBinary, launchConfig } from './debug'
import { Engine, type Lines } from './engine'
import { compareVersions, fetchLatestRelease, installRelease, parseVersion, platformAsset } from './installer'
import { isMain, registerCallHierarchy, registerCompletion, registerLints, registerReferences, registerReferencesLens, registerRunLens, registerSelectionRanges } from './language'
import { registerTests } from './testing'
import { Toolchains, type Refusal } from './toolchains'

const OFFICIAL = 'anomalyco.blood'
const CODELLDB = 'vadimcn.vscode-lldb'
let client: LanguageClient | undefined
let log: vscode.LogOutputChannel
let status: vscode.LanguageStatusItem
let toolchains: Toolchains
/** The Blood version the user chose for a project, by its folder. */
let choices: vscode.Memento
const compilerChanged = new vscode.EventEmitter<void>()
// A program that is being built or debugged is not built over.
const building = new Set<string>()
const sessions = new Set<vscode.DebugSession>()
// Projects the user was told about since the compiler was last restarted by hand.
const told = new Set<string>()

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
async function showCompiler(command: string | undefined, env?: Record<string, string>) {
  status.severity = command ? vscode.LanguageStatusSeverity.Information : vscode.LanguageStatusSeverity.Warning
  status.command = command
    ? { title: 'Restart Server', command: 'bloodier.restartServer' }
    : { title: 'Set Path', command: 'workbench.action.openSettings', arguments: ['bloodier.compilerPath'] }
  status.text = command ? 'Blood' : 'No Blood compiler'
  status.detail = command ?? (vscode.workspace.isTrusted ? 'formatting and highlighting only' : 'this workspace is not trusted')
  if (!command) return
  try {
    const version = /blood (\d\S*)/.exec((await capture(command, ['--version'], homedir(), undefined, env)).out)?.[1]
    if (version && status.detail === command) status.text = `Blood ${version}`
  } catch (e) { log.warn(`blood --version: ${e}`) }
}

/** What to add to the compiler's environment in this project. Packages of one workspace share its pin and the user's choice. */
const env = (root: string) => toolchains.env(pinRoot(root, vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root))?.uri.fsPath ?? root))

const CHOICES = 'toolchains'
const chosen = () => choices.get<Record<string, string>>(CHOICES, {})

/** One server works for the whole window, so a version chosen for a project in it applies to the server too. */
async function serverEnv() {
  for (const root of Object.keys(chosen())) {
    const env = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(root)) && await toolchains.env(root)
    if (env) return env
  }
}

/** Tells the user, once for each project, that its pinned Blood version stops the compiler, and offers that version. */
async function pinRefused(root: string, { version, reason, installed }: Refusal) {
  const key = JSON.stringify([root, version, installed])
  if (told.has(key)) return
  told.add(key)
  log.warn(`${root}: ${reason}`)
  const use = `Use Blood ${version} Here`, details = 'Show Details'
  const text = `${basename(root)} pins Blood ${version}, and your Blood compiler does not switch to it on its own. So completion, references, lints and tests do not work in this project.`
  const pick = installed
    ? await vscode.window.showWarningMessage(`${text} Blood ${version} is installed. Use it if you trust this project.`, use, details)
    : await vscode.window.showWarningMessage(`${text} Blood ${version} is not installed.`, details)
  if (pick === details) log.show()
  if (pick === use) await useToolchain(root, version)
}

async function useToolchain(root: string, version: string) {
  await choices.update(CHOICES, { ...chosen(), [root]: version })
  await startServer()
}

let starts = 0
async function startServer() {
  const turn = ++starts
  await stopServer()
  toolchains.clear()
  compilerChanged.fire()
  const command = trustedCompiler(), env = await serverEnv()
  if (turn !== starts) return // a later start takes over
  void showCompiler(command, env)
  if (!vscode.workspace.isTrusted || !serverWanted()) return
  if (!command) { log.info('No blood compiler found: formatting and highlighting only.'); return }
  // The client passes `env` on as the whole environment.
  const c = new LanguageClient('bloodier', 'Blood Language Server', { command, args: ['lsp'], options: { env: { ...process.env, ...env } } }, {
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

function bloodTask(command: string, args: string[], cwd: string, env?: Record<string, string>, definition: vscode.TaskDefinition = { type: 'blood', command: args[0] }): vscode.Task {
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(cwd)) ?? vscode.TaskScope.Workspace
  const task = new vscode.Task(definition, folder, `blood ${args[0]}`, 'Bloodier', new vscode.ProcessExecution(command, args, { cwd, env }), ['$blood', '$blood-lint'])
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true }
  if (args[0] === 'check' || args[0] === 'build') task.group = vscode.TaskGroup.Build
  if (args[0] === 'test') task.group = vscode.TaskGroup.Test
  return task
}

async function runInTerminal(args: string[], cwd: string) {
  const command = await requireCompiler()
  if (command) await vscode.tasks.executeTask(bloodTask(command, args, cwd, await env(cwd)))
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
  async provideTasks() {
    const command = trustedCompiler(), { cwd } = currentProject()
    if (!command || !cwd) return []
    const added = await env(cwd)
    return VERBS.map(v => bloodTask(command, [v], cwd, added))
  },
  async resolveTask({ definition }) {
    const command = trustedCompiler(), { cwd } = currentProject()
    if (!command || !cwd || !VERBS.includes(definition.command)) return
    const args = Array.isArray(definition.args) ? definition.args.map(String) : []
    return bloodTask(command, [definition.command, ...args], cwd, await env(cwd), definition)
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

async function debugMain(summaries: string, uri?: vscode.Uri, name?: string) {
  if (!vscode.extensions.getExtension(CODELLDB)) {
    const pick = await vscode.window.showErrorMessage('Debugging Blood programs requires the CodeLLDB extension.', 'Install CodeLLDB')
    if (pick === 'Install CodeLLDB') void vscode.commands.executeCommand('workbench.extensions.installExtension', CODELLDB)
    return
  }
  const command = await requireCompiler()
  if (!command) return
  let root: string | undefined, folder: vscode.WorkspaceFolder | undefined, script = false
  if (uri) {
    const doc = await vscode.workspace.openTextDocument(uri)
    if (doc.isDirty && !(await doc.save())) return
    folder = vscode.workspace.getWorkspaceFolder(uri)
    root = projectRoot(uri.fsPath, folder?.uri.fsPath ?? '')
    script = !root
  } else {
    const cur = currentProject()
    if (cur.doc?.isDirty && cur.file && !(await cur.doc.save())) return
    script = !!cur.file && !cur.root
    root = cur.root ?? cur.cwd
    folder = cur.doc ? vscode.workspace.getWorkspaceFolder(cur.doc.uri) : vscode.workspace.workspaceFolders?.[0]
  }
  if (script) { void vscode.window.showErrorMessage('This file is not in a Blood project (package.blood). It can run as a script, but blood cannot build it for debugging.'); return }
  if (!root) { void vscode.window.showErrorMessage('Open a Blood project folder (with package.blood) to debug.'); return }

  const program = debugBinary(tmpdir(), root, name)
  if (building.has(program) || [...sessions].some(s => s.configuration.program === program)) {
    void vscode.window.showInformationMessage('This program is already being debugged. Stop that session first.')
    return
  }
  building.add(program)
  try {
    mkdirSync(dirname(program), { recursive: true })
    if (await debugBuildSucceeds(command, debugArguments(name, program), root)) await vscode.debug.startDebugging(folder, launchConfig(name, program, root, summaries))
  } finally { building.delete(program) }
}

function debugBuildSucceeds(command: string, args: string[], root: string) {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Building Blood program for debugging…', cancellable: true }, async (_p, token) => {
    const abort = new AbortController()
    token.onCancellationRequested(() => abort.abort())
    try {
      const { out, err } = await capture(command, args, root, abort.signal, await env(root))
      if (abort.signal.aborted) return false
      const failure = buildFailure(out, err)
      if (!failure) return true
      log.error(`blood build --dev --symbols: ${failure.full}`)
      void vscode.window.showErrorMessage(`Debug build failed: ${failure.line}`, 'Show Output').then(pick => { if (pick) log.show() })
    } catch (e) {
      log.error(`blood build --dev --symbols: ${e}`)
      void vscode.window.showErrorMessage(`Debug build failed: ${e}`)
    }
    return false
  })
}

async function updateCompiler() {
  if (!platformAsset('0.0.0')) {
    void vscode.window.showErrorMessage(`No prebuilt Blood compiler is available for ${process.platform}/${process.arch}.`)
    return
  }
  const existing = compiler()
  let current: string | undefined
  if (existing) {
    try { current = parseVersion((await capture(existing, ['--version'], homedir())).out) } catch { /* ignore */ }
  }
  let latest
  try {
    latest = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking latest Blood release…' }, () => fetchLatestRelease())
  } catch (e) {
    log.error(`checking Blood release: ${e}`)
    void vscode.window.showErrorMessage(`Could not check Blood releases: ${e}`)
    return
  }
  if (current && compareVersions(current, latest.version) >= 0) {
    const pick = await vscode.window.showInformationMessage(`Blood ${current} is already up to date.`, 'Reinstall')
    if (pick !== 'Reinstall') return
  } else {
    const action = current ? 'Update' : 'Install'
    const label = current ? `Update Blood compiler from ${current} to ${latest.version}?` : `Install Blood compiler ${latest.version} to ~/.blood?`
    const pick = await vscode.window.showInformationMessage(label, action)
    if (pick !== action) return
  }
  const rootDir = join(homedir(), '.blood')
  try {
    const installed = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing Blood ${latest.version}`, cancellable: true }, async (progress, token) => {
      const abort = new AbortController()
      token.onCancellationRequested(() => abort.abort())
      return installRelease(latest, rootDir, abort.signal, (stage, received, total) => {
        const detail = received && total ? ` (${Math.round(received / 1048576)}/${Math.round(total / 1048576)} MB)` : ''
        progress.report({ message: `${stage}${detail}` })
      })
    })
    await startServer()
    const why = otherCompiler(installed, compiler(), config().get('compilerPath', ''), process.env.PATH)
    if (why) void vscode.window.showWarningMessage(`Blood ${latest.version} is in ~/.blood, but Bloodier does not use it: ${why}.`)
    else void vscode.window.showInformationMessage(`Installed Blood ${latest.version}.`)
  } catch (e) {
    if (String(e).includes('AbortError')) return
    log.error(`installing Blood ${latest.version}: ${e}`)
    void vscode.window.showErrorMessage(`Installing Blood ${latest.version} failed: ${e}`)
  }
}

export async function activate(context: vscode.ExtensionContext) {
  log = vscode.window.createOutputChannel('Bloodier', { log: true })
  const engine = new Engine(join(context.extensionPath, 'dist'))
  status = vscode.languages.createLanguageStatusItem('bloodier.compiler', { language: 'blood' })
  status.name = 'Blood Compiler'
  choices = context.workspaceState
  toolchains = new Toolchains({ compiler: trustedCompiler, chosen: root => chosen()[root], refused: (root, refusal) => void pinRefused(root, refusal) })
  const manifests = vscode.workspace.createFileSystemWatcher('**/{workspace,package}.blood')
  const onManifest = async () => { if (await toolchains.recheck()) await startServer() }
  const formatter = formattingProvider(engine)
  const options = { engine, log, compiler: trustedCompiler, env, onCompiler: compilerChanged.event }
  const summaries = context.asAbsolutePath(join('dist', 'blood_str.py'))
  context.subscriptions.push(
    log, engine, status,
    manifests, manifests.onDidChange(onManifest), manifests.onDidCreate(onManifest), manifests.onDidDelete(onManifest),
    vscode.languages.registerDocumentFormattingEditProvider({ language: 'blood' }, formatter),
    vscode.languages.registerDocumentRangeFormattingEditProvider({ language: 'blood' }, formatter),
    registerLints(options), registerReferences(options), registerCallHierarchy(options), registerReferencesLens(options),
    registerSelectionRanges(options), registerCompletion(options), registerRunLens(options),
    vscode.tasks.registerTaskProvider('blood', taskProvider),
    vscode.commands.registerCommand('bloodier.runMain', runMain),
    vscode.commands.registerCommand('bloodier.runWithArguments', (uri?: vscode.Uri, name?: string, typed?: string) => runWithArguments(context.workspaceState, engine, uri, name, typed)),
    vscode.commands.registerCommand('bloodier.debugMain', (uri?: vscode.Uri, name?: string) => debugMain(summaries, uri, name)),
    vscode.commands.registerCommand('bloodier.debug', () => debugMain(summaries)),
    vscode.debug.onDidStartDebugSession(s => sessions.add(s)),
    vscode.debug.onDidTerminateDebugSession(s => sessions.delete(s)),
    vscode.commands.registerCommand('bloodier.updateCompiler', updateCompiler),
    ...VERBS.map(v => vscode.commands.registerCommand(`bloodier.${v}`, () => runVerb(v))),
    registerTests({ engine, log, compiler: requireCompiler, env, runInTerminal }),
    vscode.commands.registerCommand('bloodier.restartServer', () => { told.clear(); return startServer() }),
    vscode.workspace.onDidGrantWorkspaceTrust(startServer),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (e.affectsConfiguration('bloodier.compilerPath') || e.affectsConfiguration('bloodier.languageServer')) void startServer()
    }),
  )
  void startServer()
}

export const deactivate = stopServer
