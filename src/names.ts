import type { FoundSymbol, Spot } from './engine'

/** Names the compiler knows, arranged for completion. */
export type Known = { name: string; kind: string; sig: string; file?: string }
/** `known` is missing for a part of a path that is only a namespace. */
export type Entry = { label: string; path: string; known?: Known }
export type Names = Map<string, Map<string, Entry>>
export type PostfixSnippet = { label: string; detail: string; snippet: string }
export type Caller = { name: string; kind?: string; file: string; line: number }

/** Reads what `blood --json map --sig` prints; undefined when it is something else. */
export function readNames(text: string, publicOnly = false): Known[] | undefined {
  let json: any
  try { json = JSON.parse(text) } catch { return undefined }
  if (!Array.isArray(json?.sigs)) return undefined
  return json.sigs
    .filter((s: any) => s.kind !== 'impl' && s.kind !== 'test' && (!publicOnly || /^pub /.test(s.sig)))
    .map((s: any): Known => {
      const name = String(s.name).replace(/r#/g, '')
      return { name, kind: s.kind, sig: shortSig(String(s.sig), name), file: s.file ? String(s.file) : undefined }
    })
}

/**
 * Blood 0.0.26 declares `pub fn hello.add(..)` where older versions write `pub fn add(..)`. Cuts the namespace
 * off the declared name, and only there; a type in front of the name stays, as in `Point.norm`.
 */
export function shortSig(sig: string, name: string): string {
  return sig.replace(/^((?:\w+ )*(?:fn|struct|enum|trait|service|layer|type|const) )([\w.#]+)/, (whole, head: string, declared: string) => {
    if (declared.replace(/r#/g, '') !== name) return whole
    const parts = declared.split('.')
    // Types start with a capital, except the built-in ones.
    const type = parts.findIndex(p => /^(r#)?[A-Z]/.test(p) || p === 'buf' || SCALARS.includes(p))
    return head + parts.slice(type).join('.')
  })
}

/** Reads single- or multi-symbol `blood --json show --callers` output into a map by target name. */
export function readCallers(text: string): Map<string, Caller[]> | undefined {
  let json: any
  try { json = JSON.parse(text) } catch { return undefined }
  const out = new Map<string, Caller[]>()
  const add = (item: any) => {
    if (typeof item?.target === 'string' && Array.isArray(item.callers)) {
      out.set(item.target.replace(/r#/g, ''), item.callers)
    }
  }
  if (Array.isArray(json?.items)) json.items.forEach(add)
  else add(json)
  return out.size ? out : undefined
}

/** Where `users`, the callers in one file, use a name; `spots` are the places the name appears in that file. */
export function useSpots(users: Caller[], symbols: FoundSymbol[], spots: Spot[]): Spot[] {
  const found = new Map<string, Spot>()
  for (const user of users) {
    // By name first: lines can be off while the file has unsaved changes.
    const s = symbols.find(s => s.name === user.name)
    const [from, to] = s ? [s.line, s.endLine] : [user.line - 1, user.line - 1]
    const inside = spots.filter(p => p.line >= from && p.line <= to && !(s && s.at.line === p.line && s.at.start === p.start))
    // It can be used without its name, as in `.{ x: 1 }`; then the user itself is the best place to show.
    for (const p of inside.length ? inside : [s ? s.at : { line: from, start: 0, end: 0 }]) found.set(`${p.line}:${p.start}`, p)
  }
  return [...found.values()]
}

/**
 * The declaration that a call in `self`, under `namespace`, goes to. Blood reads a path from the namespace or
 * from the top, and in a method a bare name can also be another function of the same type.
 */
export function resolveCall(known: Known[], callee: string, namespace: string, self: string): Known | undefined {
  const join = (...parts: string[]) => parts.filter(Boolean).join('.')
  const type = self.slice(namespace ? namespace.length + 1 : 0).split('.').slice(0, -1).join('.')
  const paths = [join(namespace, callee), callee, ...(type && !callee.includes('.') ? [join(namespace, type, callee)] : [])]
  for (const path of paths) {
    const hit = known.find(k => k.name === path)
    if (hit) return hit
  }
}

const escapeSnippet = (s: string) => s.replace(/[\\$}]/g, '\\$&')

/** Expressions that `!` can go straight in front of. */
const TIGHT = new Set(['primary', 'identifier', 'raw_identifier', 'number', 'boolean', 'string', 'call_expr', 'generic_call_expr', 'call_block_expr', 'member_expr', 'index_expr', 'unary_expr', 'question_expr', 'construct_expr', 'if_expr', 'match_expr'])
/** What `try` accepts, besides a block. */
const CALLS = new Set(['call_expr', 'generic_call_expr', 'call_block_expr'])

/** Postfix completion snippets for an expression before `.<prefix>`; `kind` and `braced` are what the parser saw. */
export function postfixItems(expr: string, prefix: string, standalone: boolean, kind = '', braced = false): PostfixSnippet[] {
  const safe = escapeSnippet(expr)
  const dbg = /^[A-Za-z_]\w*$/.test(expr) && !KEYWORDS.includes(expr) ? 'dbg("\\$' + safe + '")$0' : 'dbg("\\${' + safe + '}")$0'
  const head = (s: string) => braced ? `(${s})` : s
  const not = (s: string) => TIGHT.has(kind) ? `!${s}` : `!(${s})`
  const all: (PostfixSnippet & { standalone?: boolean })[] = [
    { label: 'if', detail: `if ${head(expr)} { ... }`, snippet: `if ${head(safe)} {\n\t$0\n}` },
    { label: 'while', detail: `while ${head(expr)} { ... }`, snippet: `while ${head(safe)} {\n\t$0\n}` },
    { label: 'match', detail: `match ${head(expr)} { ... }`, snippet: `match ${head(safe)} {\n\t$0\n}` },
    { label: 'let', detail: `let name = ${expr}`, snippet: `let \${1:name} = ${safe}$0`, standalone: true },
    { label: 'return', detail: `return ${expr}`, snippet: `return ${safe}$0`, standalone: true },
    { label: 'dbg', detail: `dbg("${expr}")`, snippet: dbg },
    ...(CALLS.has(kind) ? [{ label: 'try', detail: `try ${expr}`, snippet: `try ${safe}$0` }] : []),
    { label: 'not', detail: not(expr), snippet: `${not(safe)}$0` },
    { label: 'some', detail: `.Some(${expr})`, snippet: `.Some(${safe})$0` },
    { label: 'ok', detail: `.Ok(${expr})`, snippet: `.Ok(${safe})$0` },
    { label: 'err', detail: `.Err(${expr})`, snippet: `.Err(${safe})$0` },
  ]
  return all.filter(t => (!t.standalone || standalone) && t.label.startsWith(prefix)).map(({ label, detail, snippet }) => ({ label, detail, snippet }))
}

export function arrange(...lists: Known[][]): Names {
  const names: Names = new Map()
  for (const known of lists.flat()) {
    const parts = known.name.split('.')
    for (let i = 0; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('.'), path = parts.slice(0, i + 1).join('.')
      let inside = names.get(parent)
      if (!inside) names.set(parent, inside = new Map())
      if (i === parts.length - 1) inside.set(parts[i], { label: parts[i], path, known })
      else if (!inside.has(parts[i])) inside.set(parts[i], { label: parts[i], path })
    }
  }
  return names
}

export const KEYWORDS = ['assert', 'break', 'catch', 'const', 'continue', 'defer', 'else', 'ensures', 'enum', 'errdefer', 'fail', 'fails', 'false', 'fn', 'for', 'if', 'impl', 'in', 'is', 'let', 'linear', 'loop', 'match', 'move', 'mut', 'namespace', 'needs', 'priv', 'provide', 'pub', 'requires', 'return', 'service', 'struct', 'test', 'trait', 'true', 'try', 'type', 'where', 'while']
const SCALARS = ['bool', 'f32', 'f64', 'i8', 'i16', 'i32', 'i64', 'str', 'u8', 'u16', 'u32', 'u64']
/** Names from `std` that work without a path (`@prelude` in its source). */
const PRELUDE = ['Atomic', 'Box', 'Clone', 'Copy', 'Default', 'Discard', 'Eq', 'Hash', 'Malformed', 'Map', 'Mutex', 'NotFound', 'Option', 'Ord', 'Ordering', 'Result', 'Set', 'Shared', 'Show', 'Vec']

/**
 * What can follow `before`, the text of the file up to the cursor. With a path (`std.json.`) that is what the
 * path contains; nothing when the path is a value, whose type is unknown here. Otherwise it is every name in reach.
 */
export function complete(names: Names, before: string, rest = ''): Entry[] {
  const line = before.slice(before.lastIndexOf('\n') + 1)
  if (/^\s*\/\/|\s\/\/ /.test(line)) return []
  const [, path, word] = /((?:[A-Za-z_]\w*\.)*)(\w*)$/.exec(line)!
  const cut = line.length - path.length - word.length
  if (/^\d/.test(word) || line[cut - 1] === '.') return []
  const namespace = [...before.matchAll(/^\s*namespace\s+([\w.]+)/gm)].at(-1)?.[1] ?? ''
  const own = namespace && names.get(namespace)
  if (path) {
    const p = path.slice(0, -1)
    const at = [namespace && `${namespace}.${p}`, p, PRELUDE.includes(p) && `std.${p}`].find(x => x && names.has(x))
    return at ? [...names.get(at)!.values()] : []
  }
  const found = new Map<string, Entry>()
  const add = (e: Entry) => { if (!found.has(e.label)) found.set(e.label, e) }
  if (own) own.forEach(add)
  names.get('')?.forEach(add)
  for (const n of PRELUDE) { const e = names.get('std')?.get(n); if (e) add(e) }
  for (const k of [...KEYWORDS, ...SCALARS]) add({ label: k, path: '', known: { name: k, kind: 'keyword', sig: '' } })
  // Offering anything turns off the editor's own word completion, so the words of the file belong here too.
  const text = (before.slice(0, before.length - word.length) + ' ' + rest.replace(/^\w+/, '')).replace(/\/\/.*/g, '')
  for (const [w] of text.matchAll(/\b[A-Za-z_]\w{2,}\b/g)) add({ label: w, path: '' })
  return [...found.values()]
}
