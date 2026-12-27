import { relative } from 'node:path'
import * as vscode from 'vscode'
import { capture, locate, projectRoot } from './compiler'
import type { Engine, FoundSymbol } from './engine'
import { firstLine, readLints, unusedLocal, type Finding } from './lints'
import { arrange, complete, readNames, type Entry, type Known, type Names } from './names'

export type Options = {
  engine: Engine
  log: vscode.LogOutputChannel
  /** The compiler, when there is one and the workspace is trusted. */
  compiler: () => string | undefined
}
const BLOOD: vscode.DocumentFilter = { language: 'blood', scheme: 'file' }
const LINT_TIMEOUT = 30_000
const isBlood = (d: vscode.TextDocument) => d.languageId === 'blood' && d.uri.scheme === 'file'
const folderOf = (uri: vscode.Uri) => vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath
const rootOf = (uri: vscode.Uri) => { const folder = folderOf(uri); return folder && projectRoot(uri.fsPath, folder) }
const find = (path: string, root: string) => { const f = locate(path, root, folderOf(vscode.Uri.file(root)) ?? root); return f ? vscode.Uri.file(f) : undefined }
const range = (s: { line: number; start: number; end: number }) => new vscode.Range(s.line, s.start, s.line, s.end)

/** Asks the compiler; undefined when it is missing or fails to start. */
async function ask({ compiler, log }: Options, args: string[], root: string, signal?: AbortSignal): Promise<string | undefined> {
  const command = compiler()
  if (!command) return
  try { return (await capture(command, ['--json', ...args], root, signal)).out } catch (e) { log.warn(`blood ${args[0]}: ${e}`) }
}
function until(token: vscode.CancellationToken): AbortSignal {
  const c = new AbortController()
  if (token.isCancellationRequested) c.abort()
  token.onCancellationRequested(() => c.abort())
  return c.signal
}

// ---- lints ---------------------------------------------------------------
export function registerLints(options: Options): vscode.Disposable {
  const { engine, log } = options
  const shown = vscode.languages.createDiagnosticCollection('blood lint')
  const findings = new WeakMap<vscode.Diagnostic, Finding>()
  const running = new Map<string, AbortController>()
  const slow = new Set<string>()
  const enabled = () => vscode.workspace.getConfiguration('bloodier').get('lintOnSave', true)

  // The compiler gets relative paths: it does not recognize an absolute one that goes through a symbolic link.
  async function lint(doc: vscode.TextDocument) {
    const id = doc.uri.toString(), root = rootOf(doc.uri)
    running.get(id)?.abort()
    if (!enabled() || !isBlood(doc) || doc.isDirty || !root || slow.has(root)) return
    const abort = new AbortController(), version = doc.version
    running.set(id, abort)
    let late = false
    const timer = setTimeout(() => { late = true; abort.abort() }, LINT_TIMEOUT)
    const out = await ask(options, ['lint', relative(root, doc.uri.fsPath)], root, abort.signal)
    clearTimeout(timer)
    if (running.get(id) === abort) running.delete(id)
    if (late) { slow.add(root); log.warn(`${root}: linting takes too long here, so it stops until the window reloads. Blood: Lint still works.`) }
    if (abort.signal.aborted || doc.version !== version || doc.isClosed) return
    const found = out && readLints(out)
    if (!found) { shown.delete(doc.uri); return } // the project has errors, and those are shown already
    const text = doc.getText()
    let symbols: FoundSymbol[] | undefined
    const result: vscode.Diagnostic[] = []
    for (const f of found) {
      if (f.at && find(f.at.path, root)?.fsPath !== doc.uri.fsPath) continue
      let at: vscode.Range | undefined
      // A finding about a whole symbol goes on its name.
      if (f.whole) {
        symbols ??= await engine.symbols(text)
        const s = symbols.find(s => s.name === f.symbol)
        at = s && range(s.at)
      }
      if (!at && f.at) {
        const [from, to] = firstLine(text, f.at.from, f.at.to)
        at = new vscode.Range(doc.positionAt(from), doc.positionAt(to))
      }
      if (!at) continue
      const d = new vscode.Diagnostic(at, f.suggestion ? `${f.message}\n${f.suggestion}` : f.message, f.warning ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information)
      d.source = 'blood lint'
      d.code = f.rule
      if (/^unused_/.test(f.rule) && !f.whole) d.tags = [vscode.DiagnosticTag.Unnecessary]
      findings.set(d, f)
      result.push(d)
    }
    if (doc.version === version && !doc.isClosed && !abort.signal.aborted) shown.set(doc.uri, result)
  }

  /** `blood lint --fix` changes the file on disk, so the editor's text must be there first. */
  async function fix(uri?: vscode.Uri, symbol?: string) {
    uri ??= vscode.window.activeTextEditor?.document.uri
    const doc = uri && await vscode.workspace.openTextDocument(uri)
    const root = doc && isBlood(doc) && rootOf(doc.uri)
    if (!doc || !root) { void vscode.window.showInformationMessage('Open a .blood file of a Blood project first.'); return }
    if (!options.compiler()) { void vscode.window.showErrorMessage('Fixing lints needs the blood compiler and a trusted workspace.'); return }
    if (doc.isDirty && !(await doc.save())) return
    const out = await ask(options, ['lint', '--fix', symbol ?? relative(root, doc.uri.fsPath)], root)
    let report: any
    try { report = JSON.parse(out ?? '') } catch { /* reported below */ }
    if (!report?.ok) { log.warn(`blood lint --fix: ${out}`); void vscode.window.showWarningMessage('Nothing was fixed. The Bloodier output channel says why.'); return }
    vscode.window.setStatusBarMessage(report.sites ? `$(check) Fixed ${report.sites} lint${report.sites === 1 ? '' : 's'}` : 'Nothing to fix automatically', 5000)
    if (!report.sites) void lint(doc)
  }

  const actions: vscode.CodeActionProvider = {
    provideCodeActions(doc, _range, context) {
      const out: vscode.CodeAction[] = []
      const action = (title: string, d: vscode.Diagnostic) => {
        const a = new vscode.CodeAction(title, vscode.CodeActionKind.QuickFix)
        a.diagnostics = [d]
        out.push(a)
        return a
      }
      for (const d of shown.get(doc.uri) ?? []) {
        const f = findings.get(d)
        if (!f || !context.diagnostics.some(c => c.range.isEqual(d.range) && c.code === d.code)) continue
        if (f.fixable) action(`Apply lint fixes to ${f.symbol}`, d).command = { title: 'Fix', command: 'bloodier.fixLints', arguments: [doc.uri, f.symbol] }
        const at = doc.isDirty ? undefined : unusedLocal(f, doc.getText())
        if (at != null) {
          const a = action('Mark as unused with _', d)
          a.edit = new vscode.WorkspaceEdit()
          a.edit.insert(doc.uri, doc.positionAt(at), '_')
        }
      }
      return out
    },
  }
  const lintOpen = () => { for (const e of vscode.window.visibleTextEditors) void lint(e.document) }
  lintOpen()
  return vscode.Disposable.from(
    shown,
    vscode.languages.registerCodeActionsProvider(BLOOD, actions, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.commands.registerCommand('bloodier.fixLints', fix),
    vscode.workspace.onDidSaveTextDocument(lint),
    // `lint --fix` and other tools change files on disk; the editor then reloads them without a save.
    vscode.workspace.onDidChangeTextDocument(e => { if (isBlood(e.document) && !e.document.isDirty && e.contentChanges.length) void lint(e.document) }),
    vscode.window.onDidChangeActiveTextEditor(e => { if (e && !shown.has(e.document.uri)) void lint(e.document) }),
    vscode.workspace.onDidCloseTextDocument(d => { running.get(d.uri.toString())?.abort(); shown.delete(d.uri) }),
    vscode.workspace.onDidGrantWorkspaceTrust(lintOpen),
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('bloodier.lintOnSave')) return
      if (enabled()) lintOpen(); else shown.clear()
    }),
    { dispose: () => running.forEach(a => a.abort()) },
  )
}

// ---- find all references -------------------------------------------------
export function registerReferences(options: Options): vscode.Disposable {
  const { engine } = options

  /** The compiler's name for what is at the cursor. */
  async function nameAt(doc: vscode.TextDocument, position: vscode.Position): Promise<{ name: string; at: vscode.Location } | undefined> {
    const here = (await engine.symbols(doc.getText())).find(s => range(s.at).contains(position))
    if (here) return { name: here.name, at: new vscode.Location(doc.uri, range(here.at)) }
    const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', doc.uri, position)
    const first = found?.[0]
    if (!first) return
    const [uri, start] = 'targetUri' in first ? [first.targetUri, (first.targetSelectionRange ?? first.targetRange).start] : [first.uri, first.range.start]
    const target = await vscode.workspace.openTextDocument(uri)
    const s = (await engine.symbols(target.getText())).find(s => range(s.at).contains(start))
    return s && { name: s.name, at: new vscode.Location(uri, range(s.at)) }
  }

  return vscode.languages.registerReferenceProvider(BLOOD, {
    async provideReferences(doc, position, context, token) {
      const root = rootOf(doc.uri)
      if (!root || !options.compiler()) return
      const target = await nameAt(doc, position)
      if (!target || token.isCancellationRequested) return
      const out = await ask(options, ['show', '--callers', '--kind', 'all', target.name], root, until(token))
      let callers: { name: string; file: string; line: number }[] | undefined
      try { callers = JSON.parse(out ?? '').callers } catch { /* cancelled, or not a report */ }
      if (!callers || token.isCancellationRequested) return
      const byFile = new Map<string, typeof callers>()
      for (const c of callers) byFile.set(c.file, [...byFile.get(c.file) ?? [], c])
      const word = target.name.split('.').at(-1)!
      const result = context.includeDeclaration ? [target.at] : []
      for (const [path, users] of byFile) {
        const uri = find(path, root)
        if (!uri) continue
        const text = (await vscode.workspace.openTextDocument(uri)).getText()
        const [symbols, spots] = await Promise.all([engine.symbols(text), engine.uses(text, word)])
        for (const user of users) {
          // By name first: lines can be off while the file has unsaved changes.
          const s = symbols.find(s => s.name === user.name)
          const [from, to] = s ? [s.line, s.endLine] : [user.line - 1, user.line - 1]
          const inside = spots.filter(p => p.line >= from && p.line <= to && !(s && s.at.line === p.line && s.at.start === p.start))
          // It can be used without its name, as in `.{ x: 1 }`; then the user itself is the best place to show.
          if (inside.length) result.push(...inside.map(p => new vscode.Location(uri, range(p))))
          else result.push(new vscode.Location(uri, s ? range(s.at) : new vscode.Position(from, 0)))
        }
      }
      return result
    },
  })
}

// ---- completion ----------------------------------------------------------
const KINDS: Record<string, vscode.CompletionItemKind> = {
  fn: vscode.CompletionItemKind.Function, struct: vscode.CompletionItemKind.Struct, enum: vscode.CompletionItemKind.Enum,
  trait: vscode.CompletionItemKind.Interface, service: vscode.CompletionItemKind.Interface, layer: vscode.CompletionItemKind.Class,
  bundle: vscode.CompletionItemKind.Class, const: vscode.CompletionItemKind.Constant, refined: vscode.CompletionItemKind.Struct,
  type: vscode.CompletionItemKind.Struct, keyword: vscode.CompletionItemKind.Keyword,
}

export function registerCompletion(options: Options): vscode.Disposable {
  type Project = { std?: Known[]; own?: Known[]; names: Names; stale: boolean; loading?: Promise<void> }
  const projects = new Map<string, Project>()

  function load(root: string): Promise<void> {
    const p: Project = projects.get(root) ?? { names: new Map(), stale: true }
    projects.set(root, p)
    if (!p.stale || !options.compiler()) return p.loading ?? Promise.resolve()
    return p.loading ??= (async () => {
      while (p.stale) { // a save during a load asks for another one
        p.stale = false
        const [own, std] = await Promise.all([ask(options, ['map', '--sig'], root), p.std ? undefined : ask(options, ['map', '--sig', '--in', 'std'], root)])
        // A project with errors has no list: the last one is still good, and the next save tries again.
        p.own = (own && readNames(own)) || p.own
        p.std ??= (std && readNames(std, true)) || undefined
        p.names = arrange(p.std ?? [], p.own ?? [])
      }
    })().finally(() => { p.loading = undefined })
  }
  const warm = (d?: vscode.TextDocument) => { const root = d && isBlood(d) && rootOf(d.uri); if (root) void load(root) }
  warm(vscode.window.activeTextEditor?.document)

  class Item extends vscode.CompletionItem {
    constructor(readonly entry: Entry, readonly root: string | undefined) {
      super(entry.label, entry.known ? KINDS[entry.known.kind] ?? vscode.CompletionItemKind.Value : entry.path ? vscode.CompletionItemKind.Module : vscode.CompletionItemKind.Text)
      if (entry.known?.sig) this.detail = entry.known.sig
      this.sortText = `${entry.path ? 0 : entry.known ? 1 : 2}${entry.label}`
    }
  }
  const provider: vscode.CompletionItemProvider<Item> = {
    async provideCompletionItems(doc, position) {
      const root = rootOf(doc.uri)
      if (root) {
        const loading = load(root)
        if (!projects.get(root)!.names.size) await loading
      }
      const text = doc.getText(), at = doc.offsetAt(position)
      return complete(root ? projects.get(root)!.names : new Map(), text.slice(0, at), text.slice(at)).map(e => new Item(e, root))
    },
    async resolveCompletionItem(item, token) {
      const name = item.entry.known && item.entry.path
      if (!name || !item.root) return item
      const out = await ask(options, ['show', '--sig', '--docs', name], item.root, until(token))
      try {
        const doc = JSON.parse(out ?? '')
        const text = (doc.items?.[0] ?? doc).doc
        if (text) item.documentation = new vscode.MarkdownString(text)
      } catch { /* no documentation then */ }
      return item
    },
  }
  return vscode.Disposable.from(
    vscode.languages.registerCompletionItemProvider(BLOOD, provider, '.'),
    vscode.window.onDidChangeActiveTextEditor(e => warm(e?.document)),
    vscode.workspace.onDidGrantWorkspaceTrust(() => warm(vscode.window.activeTextEditor?.document)),
    vscode.workspace.onDidSaveTextDocument(d => {
      const root = isBlood(d) && rootOf(d.uri), p = root && projects.get(root)
      if (p) { p.stale = true; void load(root) }
    }),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('bloodier.compilerPath')) projects.clear() }),
  )
}

// ---- Run above main ------------------------------------------------------
export const isMain = (s: FoundSymbol) => s.kind === 'fn' && /(^|\.)main$/.test(s.name)

export function registerRunLens({ engine }: Options): vscode.Disposable {
  const changed = new vscode.EventEmitter<void>()
  return vscode.Disposable.from(
    changed,
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('bloodier.runLens')) changed.fire() }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => changed.fire()),
    vscode.languages.registerCodeLensProvider(BLOOD, {
      onDidChangeCodeLenses: changed.event,
      async provideCodeLenses(doc) {
        if (!vscode.workspace.isTrusted || !vscode.workspace.getConfiguration('bloodier').get('runLens', true)) return []
        return (await engine.symbols(doc.getText())).filter(isMain).flatMap(s => [
          new vscode.CodeLens(range(s.at), { title: '$(play) Run', command: 'bloodier.runMain', arguments: [doc.uri, s.name] }),
          new vscode.CodeLens(range(s.at), { title: 'Run (Release)', command: 'bloodier.runMain', arguments: [doc.uri, s.name, true] }),
          new vscode.CodeLens(range(s.at), { title: 'Run with Arguments…', command: 'bloodier.runWithArguments', arguments: [doc.uri, s.name] }),
        ])
      },
    }),
  )
}
