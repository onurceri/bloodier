import { relative } from 'node:path'
import * as vscode from 'vscode'
import { capture, locate, projectRoot } from './compiler'
import type { Engine, FoundSymbol } from './engine'
import { firstLine, readLints, unusedLocal, type Finding } from './lints'
import { arrange, complete, postfixItems, readCallers, readNames, resolveCall, useSpots, type Caller, type Entry, type Known, type Names } from './names'

export type Options = {
  engine: Engine
  log: vscode.LogOutputChannel
  /** The compiler, when there is one and the workspace is trusted. */
  compiler: () => string | undefined
  /** What to add to the environment of the compiler in this project. */
  env: (root: string) => Promise<Record<string, string> | undefined>
  /** Fires when the compiler or its settings may have changed. */
  onCompiler: vscode.Event<void>
}
const BLOOD: vscode.DocumentFilter = { language: 'blood', scheme: 'file' }
const LINT_TIMEOUT = 30_000
const isBlood = (d: vscode.TextDocument) => d.languageId === 'blood' && d.uri.scheme === 'file'
const folderOf = (uri: vscode.Uri) => vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath
const rootOf = (uri: vscode.Uri) => { const folder = folderOf(uri); return folder && projectRoot(uri.fsPath, folder) }
const find = (path: string, root: string) => { const f = locate(path, root, folderOf(vscode.Uri.file(root)) ?? root); return f ? vscode.Uri.file(f) : undefined }
const range = (s: { line: number; start: number; end: number }) => new vscode.Range(s.line, s.start, s.line, s.end)

/** Asks the compiler; undefined when it is missing or fails to start. */
async function ask({ compiler, env, log }: Options, args: string[], root: string, signal?: AbortSignal): Promise<string | undefined> {
  const command = compiler()
  if (!command) return
  try { return (await capture(command, ['--json', ...args], root, signal, await env(root))).out } catch (e) { log.warn(`blood ${args[0]}: ${e}`) }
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
  return vscode.Disposable.from(
    shown,
    vscode.languages.registerCodeActionsProvider(BLOOD, actions, { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    vscode.commands.registerCommand('bloodier.fixLints', fix),
    vscode.workspace.onDidSaveTextDocument(lint),
    // `lint --fix` and other tools change files on disk; the editor then reloads them without a save.
    vscode.workspace.onDidChangeTextDocument(e => { if (isBlood(e.document) && !e.document.isDirty && e.contentChanges.length) void lint(e.document) }),
    vscode.window.onDidChangeActiveTextEditor(e => { if (e && !shown.has(e.document.uri)) void lint(e.document) }),
    vscode.workspace.onDidCloseTextDocument(d => { running.get(d.uri.toString())?.abort(); shown.delete(d.uri) }),
    options.onCompiler(lintOpen), // also fires at the start and when the workspace becomes trusted
    vscode.workspace.onDidChangeConfiguration(e => {
      if (!e.affectsConfiguration('bloodier.lintOnSave')) return
      if (enabled()) lintOpen(); else shown.clear()
    }),
    { dispose: () => running.forEach(a => a.abort()) },
  )
}

// ---- find all references -------------------------------------------------
type ResolvedSymbol = { name: string; kind: string; line: number; endLine: number; at: vscode.Location }

/** The compiler's name for what is at the cursor. */
async function nameAt(engine: Engine, doc: vscode.TextDocument, position: vscode.Position): Promise<ResolvedSymbol | undefined> {
  const here = (await engine.symbols(doc.getText())).find(s => range(s.at).contains(position))
  if (here) return { ...here, at: new vscode.Location(doc.uri, range(here.at)) }
  const found = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>('vscode.executeDefinitionProvider', doc.uri, position)
  const first = found?.[0]
  if (!first) return
  const [uri, start] = 'targetUri' in first ? [first.targetUri, (first.targetSelectionRange ?? first.targetRange).start] : [first.uri, first.range.start]
  const target = await vscode.workspace.openTextDocument(uri)
  const s = (await engine.symbols(target.getText())).find(s => range(s.at).contains(start))
  return s && { ...s, at: new vscode.Location(uri, range(s.at)) }
}

const SYMBOL_KINDS: Record<string, vscode.SymbolKind> = {
  fn: vscode.SymbolKind.Function, struct: vscode.SymbolKind.Struct, enum: vscode.SymbolKind.Enum,
  trait: vscode.SymbolKind.Interface, service: vscode.SymbolKind.Interface, layer: vscode.SymbolKind.Class,
  bundle: vscode.SymbolKind.Class, const: vscode.SymbolKind.Constant, type: vscode.SymbolKind.TypeParameter,
  test: vscode.SymbolKind.Method,
}

/**
 * Where the callers the compiler named use each name, its declaration left out: Find All References lists
 * these and the CodeLens counts them. Every file is read and parsed once.
 */
async function usesOf(engine: Engine, root: string, callers: Map<string, Caller[]>): Promise<Map<string, vscode.Location[]>> {
  const word = (name: string) => name.split('.').at(-1)!
  const files = new Map<string, { words: Set<string>; targets: Map<string, Caller[]> }>()
  for (const [name, users] of callers) {
    for (const user of users) {
      let file = files.get(user.file)
      if (!file) files.set(user.file, file = { words: new Set(), targets: new Map() })
      file.words.add(word(name))
      file.targets.set(name, [...file.targets.get(name) ?? [], user])
    }
  }
  const result = new Map<string, vscode.Location[]>([...callers.keys()].map(name => [name, []]))
  for (const [path, { words, targets }] of files) {
    const uri = find(path, root)
    if (!uri) continue
    const { symbols, uses } = await engine.index((await vscode.workspace.openTextDocument(uri)).getText(), [...words])
    for (const [name, users] of targets) result.get(name)!.push(...useSpots(users, symbols, uses[word(name)] ?? []).map(p => new vscode.Location(uri, range(p))))
  }
  return result
}

/** Asks the compiler who uses `names`, then finds the places. Names it does not know are not in the result. */
async function referencesTo(options: Options, root: string, names: string[], signal: AbortSignal) {
  const out = await ask(options, ['show', '--callers', '--kind', 'all', ...names], root, signal)
  const callers = out && !signal.aborted ? readCallers(out) : undefined
  return callers && usesOf(options.engine, root, callers)
}

export function registerReferences(options: Options): vscode.Disposable {
  return vscode.languages.registerReferenceProvider(BLOOD, {
    async provideReferences(doc, position, context, token) {
      const root = rootOf(doc.uri)
      if (!root || !options.compiler()) return
      const target = await nameAt(options.engine, doc, position)
      if (!target || token.isCancellationRequested) return
      const uses = (await referencesTo(options, root, [target.name], until(token)))?.get(target.name)
      if (!uses || token.isCancellationRequested) return
      return context.includeDeclaration ? [target.at, ...uses] : uses
    },
  })
}

// ---- call hierarchy ------------------------------------------------------
export function registerCallHierarchy(options: Options): vscode.Disposable {
  const { engine } = options
  const makeItem = (name: string, kind: string, uri: vscode.Uri, fullRange: vscode.Range, selectionRange: vscode.Range) => {
    const short = name.split('.').at(-1) ?? name
    const detail = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : ''
    return new vscode.CallHierarchyItem(SYMBOL_KINDS[kind] ?? vscode.SymbolKind.Function, short, detail, uri, fullRange, selectionRange)
  }
  const fullName = (item: vscode.CallHierarchyItem) => item.detail ? `${item.detail}.${item.name}` : item.name

  return vscode.languages.registerCallHierarchyProvider(BLOOD, {
    async prepareCallHierarchy(doc, position, token) {
      if (!rootOf(doc.uri) || !options.compiler()) return
      const target = await nameAt(engine, doc, position)
      if (!target || token.isCancellationRequested) return
      const targetDoc = await vscode.workspace.openTextDocument(target.at.uri)
      const endCol = targetDoc.lineAt(Math.min(target.endLine, targetDoc.lineCount - 1)).text.length
      return makeItem(target.name, target.kind, target.at.uri, new vscode.Range(target.line, 0, target.endLine, endCol), target.at.range)
    },
    async provideCallHierarchyIncomingCalls(item, token) {
      const root = rootOf(item.uri)
      if (!root || !options.compiler()) return []
      const target = fullName(item)
      const out = await ask(options, ['show', '--callers', '--kind', 'all', target], root, until(token))
      const callers = out ? readCallers(out)?.get(target) : undefined
      if (!callers || token.isCancellationRequested) return []
      const byFile = new Map<string, typeof callers>()
      for (const c of callers) byFile.set(c.file, [...byFile.get(c.file) ?? [], c])
      const word = item.name
      const result: vscode.CallHierarchyIncomingCall[] = []
      for (const [path, users] of byFile) {
        const uri = find(path, root)
        if (!uri) continue
        const doc = await vscode.workspace.openTextDocument(uri)
        const text = doc.getText()
        const [symbols, spots] = await Promise.all([engine.symbols(text), engine.uses(text, word)])
        for (const user of users) {
          const s = symbols.find(s => s.name === user.name)
          const [from, to] = s ? [s.line, s.endLine] : [user.line - 1, user.line - 1]
          const inside = spots.filter(p => p.line >= from && p.line <= to && !(s && s.at.line === p.line && s.at.start === p.start))
          const sel = s ? range(s.at) : new vscode.Range(from, 0, from, 0)
          const full = new vscode.Range(from, 0, to, doc.lineAt(Math.min(to, doc.lineCount - 1)).text.length)
          const fromRanges = inside.length ? inside.map(range) : [sel]
          result.push(new vscode.CallHierarchyIncomingCall(makeItem(user.name, s?.kind ?? user.kind ?? 'fn', uri, full, sel), fromRanges))
        }
      }
      return result
    },
    async provideCallHierarchyOutgoingCalls(item, token) {
      const root = rootOf(item.uri)
      if (!root || !options.compiler()) return []
      const doc = await vscode.workspace.openTextDocument(item.uri)
      const [calls, mapOut] = await Promise.all([
        engine.calls(doc.getText(), item.range.start.line, item.range.end.line),
        ask(options, ['map', '--sig'], root, until(token)),
      ])
      const known = mapOut ? readNames(mapOut) : undefined
      if (!known || !calls.length || token.isCancellationRequested) return []
      // `item.detail` names the type too in a method, so the namespace comes from the file.
      const before = doc.getText(new vscode.Range(0, 0, item.range.start.line, 0))
      const namespace = [...before.matchAll(/^\s*namespace\s+([\w.]+)/gm)].at(-1)?.[1] ?? ''
      const selfName = fullName(item)
      const grouped = new Map<string, { known: Known; ranges: vscode.Range[] }>()
      for (const c of calls) {
        const hit = resolveCall(known, c.callee, namespace, selfName)
        if (!hit || hit.name === selfName || !hit.file) continue
        const bucket = grouped.get(hit.name) ?? { known: hit, ranges: [] }
        bucket.ranges.push(range(c.at))
        grouped.set(hit.name, bucket)
      }
      const result: vscode.CallHierarchyOutgoingCall[] = []
      for (const { known: k, ranges } of grouped.values()) {
        const uri = k.file && find(k.file, root)
        if (!uri) continue
        const targetDoc = await vscode.workspace.openTextDocument(uri)
        const s = (await engine.symbols(targetDoc.getText())).find(sym => sym.name === k.name)
        const sel = s ? range(s.at) : new vscode.Range(0, 0, 0, 0)
        const full = s ? new vscode.Range(s.line, 0, s.endLine, targetDoc.lineAt(Math.min(s.endLine, targetDoc.lineCount - 1)).text.length) : sel
        result.push(new vscode.CallHierarchyOutgoingCall(makeItem(k.name, k.kind, uri, full, sel), ranges))
      }
      return result
    },
  })
}

// ---- references CodeLens -------------------------------------------------
class ReferencesLens extends vscode.CodeLens {
  constructor(at: vscode.Range, readonly uri: vscode.Uri, readonly symbol: string, readonly symbols: string[]) { super(at) }
}
/** A name the compiler does not know has no count, and gets an empty lens instead of a wrong one. */
function counted(lens: ReferencesLens, n: number | undefined): vscode.CodeLens {
  lens.command = n == null ? { title: '', command: '' } : {
    title: `${n} ${n === 1 ? 'reference' : 'references'}`,
    command: 'bloodier.showReferences',
    arguments: [lens.uri, lens.range.start, lens.symbol],
  }
  return lens
}

export function registerReferencesLens(options: Options): vscode.Disposable {
  const { engine } = options
  const changed = new vscode.EventEmitter<void>()
  // The compiler reads saved files only, so its answer for a file holds until something is saved.
  type Answer = { counts: Promise<Map<string, number>>; known?: Map<string, number> }
  const cache = new Map<string, Answer>()
  let asking = new AbortController()
  let timer: NodeJS.Timeout | undefined
  // A save arrives twice, from the editor and from the file watcher: drop the answers at once, ask once.
  const clear = () => {
    asking.abort()
    asking = new AbortController()
    cache.clear()
    clearTimeout(timer)
    timer = setTimeout(() => changed.fire(), 500)
  }
  const onDisk = (uri: vscode.Uri) => { if (!vscode.workspace.asRelativePath(uri, false).split('/').includes('.blood')) clear() }
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.blood')

  return vscode.Disposable.from(
    changed, watcher,
    watcher.onDidCreate(onDisk), watcher.onDidChange(onDisk), watcher.onDidDelete(onDisk),
    vscode.workspace.onDidSaveTextDocument(d => { if (isBlood(d)) clear() }),
    options.onCompiler(clear),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('bloodier.referencesLens')) clear() }),
    { dispose: () => { clearTimeout(timer); asking.abort() } },
    vscode.commands.registerCommand('bloodier.showReferences', async (uri: vscode.Uri, position: vscode.Position, symbol: string) => {
      const root = rootOf(uri)
      const locations = root && (await referencesTo(options, root, [symbol], new AbortController().signal))?.get(symbol) || []
      await vscode.commands.executeCommand('editor.action.showReferences', uri, position, locations)
      return locations
    }),
    vscode.languages.registerCodeLensProvider(BLOOD, {
      onDidChangeCodeLenses: changed.event,
      async provideCodeLenses(doc) {
        if (!vscode.workspace.isTrusted || !vscode.workspace.getConfiguration('bloodier').get('referencesLens', true)) return []
        if (!rootOf(doc.uri) || !options.compiler()) return []
        const symbols = (await engine.symbols(doc.getText())).filter(s => s.kind !== 'test' && s.kind !== 'impl')
        const names = symbols.map(s => s.name)
        const known = cache.get(doc.uri.toString())?.known
        return symbols.flatMap(s => {
          const lens = new ReferencesLens(range(s.at), doc.uri, s.name, names)
          if (!known) return [lens]
          return known.has(s.name) ? [counted(lens, known.get(s.name))] : []
        })
      },
      async resolveCodeLens(lens) {
        const { uri, symbol, symbols } = lens as ReferencesLens
        const id = uri.toString(), root = rootOf(uri)
        let answer = cache.get(id)
        if (!answer) {
          const counts = (async () => {
            const uses = root ? await referencesTo(options, root, symbols, asking.signal) : undefined
            return new Map([...uses ?? []].map(([name, list]) => [name, list.length]))
          })()
          const added: Answer = { counts }
          void counts.then(known => { added.known = known })
          cache.set(id, answer = added)
        }
        return counted(lens as ReferencesLens, (await answer.counts).get(symbol))
      },
    }),
  )
}

// ---- smart selection ranges ----------------------------------------------
export function registerSelectionRanges({ engine }: Options): vscode.Disposable {
  return vscode.languages.registerSelectionRangeProvider(BLOOD, {
    async provideSelectionRanges(doc, positions, token) {
      const lists = await engine.selectionRanges(doc.getText(), positions.map(p => ({ line: p.line, character: p.character })))
      if (token.isCancellationRequested) return []
      return lists.map(spans => {
        let current: vscode.SelectionRange | undefined
        for (let i = spans.length - 1; i >= 0; i--) {
          const { start, end } = spans[i]
          current = new vscode.SelectionRange(new vscode.Range(start.line, start.character, end.line, end.character), current)
        }
        return current ?? new vscode.SelectionRange(new vscode.Range(0, 0, 0, 0))
      })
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

  class Item extends vscode.CompletionItem {
    constructor(readonly entry: Entry, readonly root: string | undefined) {
      super(entry.label, entry.known ? KINDS[entry.known.kind] ?? vscode.CompletionItemKind.Value : entry.path ? vscode.CompletionItemKind.Module : vscode.CompletionItemKind.Text)
      if (entry.known?.sig) this.detail = entry.known.sig
      this.sortText = `${entry.path ? 0 : entry.known ? 1 : 2}${entry.label}`
    }
  }
  const provider: vscode.CompletionItemProvider<vscode.CompletionItem> = {
    async provideCompletionItems(doc, position) {
      const root = rootOf(doc.uri)
      if (root) {
        const loading = load(root)
        if (!projects.get(root)!.names.size) await loading
      }
      const text = doc.getText(), at = doc.offsetAt(position)
      const entries = complete(root ? projects.get(root)!.names : new Map(), text.slice(0, at), text.slice(at))
      if (entries.length) return entries.map(e => new Item(e, root))
      const target = await options.engine.postfix(text, position.line, position.character)
      if (!target) return []
      const replaceRange = new vscode.Range(target.dot.line, target.dot.character + 1, target.end.line, target.end.character)
      const deleteExpr = vscode.TextEdit.delete(new vscode.Range(target.start.line, target.start.character, target.dot.line, target.dot.character + 1))
      return postfixItems(target.expr, target.prefix, target.standalone, target.kind, target.braced).map(t => {
        const item = new vscode.CompletionItem(t.label, vscode.CompletionItemKind.Snippet)
        item.detail = t.detail
        item.insertText = new vscode.SnippetString(t.snippet)
        item.range = replaceRange
        item.additionalTextEdits = [deleteExpr]
        item.filterText = t.label
        item.sortText = `9${t.label}`
        return item
      })
    },
    async resolveCompletionItem(item, token) {
      if (!(item instanceof Item)) return item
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
    vscode.workspace.onDidSaveTextDocument(d => {
      const root = isBlood(d) && rootOf(d.uri), p = root && projects.get(root)
      if (p) { p.stale = true; void load(root) }
    }),
    options.onCompiler(() => { projects.clear(); warm(vscode.window.activeTextEditor?.document) }),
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
        // Debugging builds the program, which blood only does inside a project; a script just runs.
        const project = projectRoot(doc.uri.fsPath, folderOf(doc.uri) ?? '')
        return (await engine.symbols(doc.getText())).filter(isMain).flatMap(s => [
          new vscode.CodeLens(range(s.at), { title: '$(play) Run', command: 'bloodier.runMain', arguments: [doc.uri, s.name] }),
          new vscode.CodeLens(range(s.at), { title: 'Run (Release)', command: 'bloodier.runMain', arguments: [doc.uri, s.name, true] }),
          new vscode.CodeLens(range(s.at), { title: 'Run with Arguments…', command: 'bloodier.runWithArguments', arguments: [doc.uri, s.name] }),
          ...(project ? [new vscode.CodeLens(range(s.at), { title: '$(debug-alt) Debug', command: 'bloodier.debugMain', arguments: [doc.uri, s.name] })] : []),
        ])
      },
    }),
  )
}
