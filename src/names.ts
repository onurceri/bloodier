/** Names the compiler knows, arranged for completion. */
export type Known = { name: string; kind: string; sig: string }
/** `known` is missing for a part of a path that is only a namespace. */
export type Entry = { label: string; path: string; known?: Known }
export type Names = Map<string, Map<string, Entry>>

/** Reads what `blood --json map --sig` prints; undefined when it is something else. */
export function readNames(text: string, publicOnly = false): Known[] | undefined {
  let json: any
  try { json = JSON.parse(text) } catch { return undefined }
  if (!Array.isArray(json?.sigs)) return undefined
  return json.sigs
    .filter((s: any) => s.kind !== 'impl' && s.kind !== 'test' && (!publicOnly || /^pub /.test(s.sig)))
    .map((s: any): Known => ({ name: String(s.name).replace(/r#/g, ''), kind: s.kind, sig: String(s.sig) }))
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
