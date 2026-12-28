import { Parser, Language } from 'web-tree-sitter'
import * as pdoc from 'prettier/doc'
const { group, indent, hardline, softline, line, ifBreak, conditionalGroup, fill, join } = pdoc.builders
const HB = new WeakMap()
const hb = d => { // contains a forced break (multi-line string literals do not count)
  if (!d || typeof d === 'string') return false
  if (Array.isArray(d) ? false : d.type === 'break-parent') return true
  if (HB.has(d)) return HB.get(d)
  const r = Array.isArray(d) ? d.some(hb) : !!d.break || hb(d.contents) || (d.parts ? hb(d.parts) : false) || (d.expandedStates ? d.expandedStates.some((x, i) => i < d.expandedStates.length - 1 && hb(x)) : false)
  HB.set(d, r); return r
}
/** Layouts to try in order. The first has no forced break, so what is around it can stay on one line. */
const preferFlat = layouts => { const d = conditionalGroup(layouts); HB.set(d, false); return d }
const NOFIT = 'x'.repeat(5000)
const LIT = { type: 'line', hard: true, literal: true }
let parser
/** `runtime` is web-tree-sitter.wasm, `grammar` is tree-sitter-blood.wasm (file paths). */
export async function init(runtime, grammar) {
  if (parser) return
  await Parser.init({ locateFile: () => runtime })
  const p = new Parser()
  p.setLanguage(await Language.load(grammar))
  parser = p
}
/** Hands `use` the root of the syntax tree, which is only valid during the call. */
export function withTree(src, use) {
  const tree = parser.parse(src)
  try { return use(tree.rootNode) } finally { tree.delete() }
}
const ATOM = new Set(['string','raw_string','block_string','bytes_string','c_string','char','number','line_comment','doc_comment','shebang','pin'])
const COMMENT = new Set(['line_comment','doc_comment'])
export function parse(src) {
  const tree = parser.parse(src)
  if (tree.rootNode.hasError) { tree.delete(); return null }
  const c = tree.walk()
  const leaves = []
  const conv = (parent) => {
    const n = { type: c.nodeType, start: c.startIndex, end: c.endIndex, parent, kids: null, leaf: false, i: -1 }
    if (!ATOM.has(n.type) && c.gotoFirstChild()) {
      n.kids = []
      do { const k = conv(n); if (k) n.kids.push(k) } while (c.gotoNextSibling())
      c.gotoParent()
    } else {
      if (n.start === n.end) return null
      n.leaf = true
      n.s = src.slice(n.start, n.end)
      if (COMMENT.has(n.type)) n.s = n.s.trimEnd()
      n.i = leaves.length
      leaves.push(n)
    }
    return n
  }
  const root = conv(null)
  c.delete(); tree.delete()
  for (let i = 0; i < leaves.length; i++) {
    const a = i ? leaves[i - 1].end : 0
    let nl = 0
    for (let p = a; p < leaves[i].start; p++) if (src.charCodeAt(p) === 10) nl++
    leaves[i].nl = nl
  }
  return { root, leaves }
}
const first = n => { while (!n.leaf) { n = n.kids[0]; if (!n) return null } return n }
const last = n => { while (!n.leaf) n = n.kids[n.kids.length - 1]; return n }
const isC = n => COMMENT.has(n.type)
const DOTTED = new Set(['member_expr','path','applied_member_expr','type_path'])
const TARGS = new Set(['type_arguments','type_parameters'])
// `tag".."` is one literal to the compiler; the grammar sees a name and a string.
// A line-leading `-x` or `|x|` starts a new expression while `- x` continues the previous line.
const lead = a => a.nl > 0 && (a.s === '-' || a.s === '|') && a.parent.type === 'binary_expr'
const glued = (a, b) => a.end === b.start && (/^[A-Za-z_]/.test(a.s) && b.s[0] === '"' || lead(a))
function space(a, b) {
  const A = a.s, B = b.s, pa = a.parent.type, pb = b.parent.type
  if (isC(b)) return ' '
  if (lead(a)) return a.end === b.start ? '' : ' '
  if (glued(a, b)) return '' // tagged string: sql".."
  if (B === ',' || B === ';') return ''
  if (A === '(' || A === '[' || B === ')' || B === ']') return ''
  if (A === '@' || A === '$' || A === '...' || A === '::' || B === '::') return ''
  if (A === '?' && pa === 'type_parameter') return ''
  if (B === '?' && pb === 'question_expr') return ''
  if (A === '.' ) return ''
  if (B === '.' && !(pb === 'implicit_variant' || pb === 'construct_expr')) return ''
  if (B === '{' && pb === 'construct_expr' && A === '.') return ''
  if ((A === '..' || A === '..=') ) return B[0] === '.' ? ' ' : ''
  if ((B === '..' || B === '..=') && pb !== 'spread') return A.endsWith('.') ? ' ' : ''
  if (pa === 'unary_expr' && (A === '!' || A === '~' || A === '-')) return A === '-' && B[0] === '-' ? ' ' : ''
  if (TARGS.has(pb) && (B === '<' || B === '>')) return B === '<' && b.parent.parent.type === 'fn_item' && A === 'fn' ? ' ' : ''
  if (TARGS.has(pa) && A === '<') return ''
  if (B === ':') return ''
  if (A === '|' && /closure/.test(pa) && a.parent.kids.find(k => k.s === '|') === a) return ''
  if (B === '|' && /closure/.test(pb) && b.parent.kids.find(k => k.s === '|') !== b) return ''
  if (B === '[' && pb === 'index_expr') return ''
  if (B === '(') {
    if (pb === 'parameters') return b.parent.parent.type === 'test_item' ? ' ' : ''
    if (['call_expr','generic_call_expr','attribute','dollar_hole','variant','fn_type','with_timeout_expr','scope_expr','continue_expr'].includes(pb)) return ''
  }
  return ' '
}
const CHAIN = new Set(['member_expr','call_expr','generic_call_expr','call_block_expr','index_expr','question_expr','applied_member_expr','path','primary','catch_expr'])
function flat(n) {
  if (n.leaf) return [n]
  if (CHAIN.has(n.type)) {
    const h = n.kids[0]
    if (h && !h.leaf && CHAIN.has(h.type)) return [...flat(h), ...n.kids.slice(1)]
  } else if (n.type === 'binary_expr') {
    const h = n.kids[0]
    if (h && h.type === 'binary_expr') return [...flat(h), ...n.kids.slice(1)]
  }
  return n.kids
}
// The grammar reads `xs.map { .. }` as two siblings; join them (and any `.next` after) for layout only.
const JOIN = new Set(['block','call_expr','generic_call_expr','tuple_expr','list_expr'])
const WRAP = new Set(['statement','let_statement','defer_statement','argument','field_initializer','assignment_expr','binary_expr','unary_expr','closure','fail_expr','assert_expr','return_expr','break_expr','try_result_expr','spread','match_arm','cast_expr'])
function attach(n, leaves) {
  if (n.leaf) return
  if (JOIN.has(n.type) && !n.joined) for (let i = 1; i < n.kids.length; i++) {
    const a = n.kids[i - 1], b = n.kids[i]
    if (a.leaf || b.leaf || !a.kids.length) continue
    const f = first(b), z = last(a)
    if (!f || f.i !== z.i + 1) continue
    const nx = leaves[f.i + 1]
    const blk = f.s === '{' && f.nl === 0, dot = f.s === '.' && nx && /^[a-z_]/.test(nx.s)
    if (!blk && !dot || z.s === ';' || z.s === ',') continue
    let R = a; while (!R.leaf && WRAP.has(R.type)) R = R.kids.at(-1)
    let L = b; while (!L.leaf && first(L) === f && (WRAP.has(L.type)) && L.kids[0]) L = L.kids[0]
    if (R.leaf || L.leaf || !(CHAIN.has(R.type))) continue
    let Lk = [L]
    if (!blk || CHAIN.has(L.type)) { Lk = flat(L); while (Lk[0] && !Lk[0].leaf && Lk[0].type !== 'block') Lk = [...Lk[0].kids, ...Lk.slice(1)] }
    const m = { type: 'call_expr', kids: [R, ...Lk], parent: null, leaf: false, joined: true }
    let top = b.type === 'statement' || b.type === 'argument' ? b.kids.length === 1 ? b.kids[0] : null : b
    if (!top) { if (b.kids.length === 2 && b.kids[1].s === ';') top = b.kids[0]; else continue }
    let nw = m
    if (top !== L) { const lp = L.parent; lp.kids[0] = m; m.parent = lp; nw = top }
    const rp = R.parent; rp.kids[rp.kids.indexOf(R)] = nw; nw.parent = rp; R.parent = m
    if (R === a) n.kids[i - 1] = nw
    if (b.kids.at(-1)?.s === ';' && b.type === 'statement') rp.kids.push(b.kids.at(-1))
    n.kids.splice(i, 1); i--
  }
  for (const k of n.kids) attach(k, leaves)
}
const CLOSE = { '(': ')', '[': ']', '{': '}' }
const COMPOUND = new Set(['if_expr','for_expr','while_expr','try_expr'])
const COMPARE = new Set(['==', '!=', '<', '>', '<=', '>='])
const CONT = new Set(['is','as','catch','else','in','from','needs','fails','where','requires','ensures','if','for'])
const inQuote = n => { for (; n; n = n.parent) if (n.type === 'quote_expr') return true; return false }
// May `;` before leaf `n` be replaced by a line break?
export function semiSafe(n) {
  if (!n) return true
  if (n.s === '}') return true
  return (/^[A-Za-z_"@0-9']/.test(n.s)) && !(CONT.has(n.s) && !['if','for'].includes(n.s))
}
const SEMI_PARENTS = new Set(['statement','let_statement','defer_statement','namespace_item','const_item'])
/**
 * The tests of a file, also when it has syntax errors. `id` is the compiler's name for a test. A file can
 * declare several namespaces; each one covers what follows it.
 */
export function findTests(src) {
  return withTree(src, root => {
    let namespace = ''
    const tests = []
    for (const n of root.namedChildren) {
      if (n.type === 'namespace_item') namespace = n.namedChildren.filter(k => k.type === 'identifier').map(k => k.text).join('.')
      if (n.type !== 'test_item') continue
      const name = n.childForFieldName('name')
      if (!name || !namespace) continue
      let text
      try { text = JSON.parse(name.text) } catch { text = name.text.slice(1, -1) }
      tests.push({ id: `${namespace}.${text}`, name: text, line: n.startPosition.row, endLine: n.endPosition.row, random: !!n.childForFieldName('parameters') || n.namedChildren.some(k => k.type === 'parameters') })
    }
    return tests
  })
}

/** A check that other text is the same code as `src`; undefined when `src` does not parse. */
function sameCode(src) {
  const A = parse(src)
  if (!A) return
  const a = signature(A)
  return o => {
    const B = parse(o)
    if (!B) return false
    const b = signature(B)
    return a.code === b.code && a.comments === b.comments && !breaks(A, B).length
  }
}
/** Changed line groups between two texts: lines `from..to` of `a` become lines `newFrom..newTo` of `b` (ends excluded). */
export function lineChanges(a, b) {
  let top = 0, enda = a.length, endb = b.length
  while (top < enda && top < endb && a[top] === b[top]) top++
  while (enda > top && endb > top && a[enda - 1] === b[endb - 1]) { enda--; endb-- }
  const n = enda - top, m = endb - top
  if (!n && !m) return []
  if (n * m > 25e6) return [{ from: top, to: enda, newFrom: top, newTo: endb }]
  const w = m + 1, len = new Uint16Array((n + 1) * w) // longest common run of lines from (i, j) on
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    len[i * w + j] = a[top + i] === b[top + j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1])
  }
  const out = []
  let i = 0, j = 0
  while (i < n || j < m) {
    if (i < n && j < m && a[top + i] === b[top + j]) { i++; j++; continue }
    const from = i, newFrom = j
    while ((i < n || j < m) && !(i < n && j < m && a[top + i] === b[top + j])) {
      if (j >= m || i < n && len[(i + 1) * w + j] >= len[i * w + j + 1]) i++; else j++
    }
    out.push({ from: top + from, to: top + i, newFrom: top + newFrom, newTo: top + j })
  }
  return out
}
/**
 * Formats only what touches the given line ranges (from 0, ends included). Returns the whole text, or null
 * when the file cannot be formatted or when the mix of old and new lines would not be the same code.
 */
export function formatRanges(input, ranges, options) {
  const full = format(input, options)
  if (full == null || full === input) return full
  const crlf = input.includes('\r\n'), lf = s => s.replace(/\r\n/g, '\n')
  const src = lf(input), a = src.split('\n'), b = lf(full).split('\n')
  const touched = c => ranges.some(r => c.from <= r.end && Math.max(c.to - 1, c.from) >= r.start)
  // Neighbouring lines that only change their spacing are changes of their own.
  const bare = l => l.replace(/\s+/g, '')
  const split = c => c.to - c.from === c.newTo - c.newFrom && a.slice(c.from, c.to).every((l, i) => bare(l) === bare(b[c.newFrom + i]))
    ? a.slice(c.from, c.to).map((_, i) => ({ from: c.from + i, to: c.from + i + 1, newFrom: c.newFrom + i, newTo: c.newFrom + i + 1 })) : [c]
  const out = a.slice()
  for (const c of lineChanges(a, b).flatMap(split).filter(touched).reverse()) out.splice(c.from, c.to - c.from, ...b.slice(c.newFrom, c.newTo))
  const text = out.join('\n')
  if (text === src) return input
  if (!sameCode(src)?.(text)) return null
  return crlf ? text.replace(/\n/g, '\r\n') : text
}

/**
 * Formats Blood source. Returns null when the source does not parse or when no result passes the
 * checks: same tokens, same tree, same comments, and line breaks only where the compiler ignores them.
 */
export function format(input, { printWidth = 100 } = {}) {
  const crlf = input.includes('\r\n')
  const src = crlf ? input.replace(/\r\n/g, '\n') : input
  if (!src.trim()) return ''
  const same = sameCode(src)
  if (!same) return null
  for (const keepSemi of [false, true]) {
    // Repeat until formatting the result changes nothing.
    let prev = render(src, printWidth, keepSemi)
    for (let i = 0; prev != null && i < 5; i++) {
      const next = render(prev, printWidth, keepSemi)
      if (next === prev) { if (same(prev)) return crlf ? prev.replace(/\n/g, '\r\n') : prev; break }
      prev = next
    }
  }
  return null
}
function render(src, width, keepSemi) {
  const P = parse(src)
  if (!P) return null
  const { root, leaves } = P
  attach(root, leaves)
  const HUG = new WeakMap()
  const hug = (d, h) => { HUG.set(d, h); return d }
  const next = l => { let i = l.i + 1; while (leaves[i] && isC(leaves[i])) i++; return leaves[i] }
  const dropSemi = l => !keepSemi && l.s === ';' && SEMI_PARENTS.has(l.parent.type) && !inQuote(l) && semiSafe(next(l))
  for (const l of leaves) if (dropSemi(l)) {
    const nx = leaves[l.i + 1]
    if (!nx || nx.nl > 0 || nx.s === '}' || isC(nx)) l.dead = true
    else l.soft = true
  }
  const prevLive = l => { let i = l.i - 1; while (i >= 0 && leaves[i].dead) i--; return leaves[i] }
  const nlBefore = l => { let k = l.nl, i = l.i - 1; while (i >= 0 && leaves[i].dead) k += leaves[i--].nl; return k }
  const gap = (n) => {
    const b = first(n), a = prevLive(b)
    if (!a) return ''
    const nl = nlBefore(b)
    if (nl > 0 || isC(a)) return nl > 1 ? [hardline, hardline] : hardline
    return space(a, b)
  }
  const isNl = n => { const b = first(n), a = prevLive(b); return !!a && (nlBefore(b) > 0 || isC(a)) }
  const leafDoc = l => {
    if (l.dead) return ''
    if (l.inline) return ifBreak('', ';')
    if (!l.s.includes('\n')) return l.s
    return l.s.split('\n').flatMap((x, i) => i ? [LIT, x] : [x])
  }
  const live = xs => xs.filter(k => !(k.leaf && k.dead) && first(k) && !(k.kids && allDead(k)))
  const allDead = k => k.leaf ? !!k.dead : k.kids.every(allDead)
  const doc = n => n.leaf ? leafDoc(n) : seq(flat(n), n)
  /** `left == right` that does not fit breaks before the operator, unless the right side can open up itself. */
  function comparison(kids, head, docs) {
    if (kids.length !== 3 || !COMPARE.has(kids[1].s) || kids.some((k, i) => isC(k) || i && isNl(k)) || hb(head)) return
    const opens = n => n.leaf ? '([{'.includes(n.s) : n.kids.some(opens)
    if (opens(kids[2])) return
    return preferFlat([head, [docs[0], indent([hardline, docs[1], ' ', docs[2]])], head])
  }
  const SPREAD = new Set() // `parameters` nodes being laid out one per line
  const isClause = n => n.type === 'brace_list' && /^(needs|fails)_clause$/.test(n.parent?.type)
  const widthOf = d => pdoc.printer.printDocToString(d, { printWidth: Infinity, tabWidth: 4, useTabs: false, endOfLine: 'lf' }).formatted.length
  /**
   * A signature is, in this order of preference:
   * on one line; one parameter per line, with the rest after `)`; `needs` and `fails` on lines of their own.
   */
  function signatureDoc(kids, head, at, docs) {
    const p = kids.findIndex(k => k.type === 'parameters')
    if (p < 0) return
    const body = kids.findIndex((k, i) => i > p && k.type === 'block')
    const end = body < 0 ? kids.length : body
    // `at` has no entry for what is inside brackets: breaks there are not the signature's.
    const own = (from, to) => kids.map((k, i) => i).filter(i => i >= from && i < to && at[i] != null)
    const clause = k => k.type === 'needs_clause' || k.type === 'fails_clause'
    if (own(p, end).some(i => isC(kids[i]) || i > p && isNl(kids[i]) && !clause(kids[i]))) return
    if (body >= 0 && isC(prevLive(first(kids[body])))) return
    let start = p
    while (start > 0 && (at[start] == null || !isNl(kids[start]))) start--
    const from = at[start], to = body < 0 ? head.length : at[body]
    const before = head.slice(from, at[p]), rest = own(p + 1, end)
    if (hb([before, docs[p], rest.map(i => docs[i])])) return
    const tail = apart => rest.map(i => apart && clause(kids[i]) ? indent([hardline, docs[i]]) : [space(prevLive(first(kids[i])), first(kids[i])), docs[i]])
    const open = apart => body < 0 ? '' : apart ? hardline : ' '
    SPREAD.add(kids[p])
    const spread = doc(kids[p])
    SPREAD.delete(kids[p])
    const layouts = [[before, docs[p], tail(false), open(false)]]
    let depth = 0
    for (let n = kids[p].parent.parent; n; n = n.parent) if (n.type !== 'source_file' && n.kids.some(k => k.s === '{')) depth++
    const fits = depth * 4 + widthOf([')', tail(false), body < 0 ? '' : ' {']) <= width
    if (!rest.some(i => clause(kids[i])) || fits && kids[p].kids.length > 2) layouts.push([before, spread, tail(false), open(false)])
    else layouts.push([before, docs[p], tail(true), open(true)], [before, spread, tail(true), open(true)])
    head.splice(from, to - from, preferFlat(layouts))
  }
  const hasC = xs => xs.some(k => isC(k))
  function seq(kids, n) {
    kids = live(kids)
    const chain = CHAIN.has(n.type) || n.type === 'binary_expr'
    const head = []
    const logical = n.type === 'binary_expr' && kids.some(k => k.leaf && (k.s === '&&' || k.s === '||')) && !kids.some((k, i) => i && isNl(k))
    let out = head, cont = null
    const at = [], docs = [] // each child's doc, and where it sits in `head`
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]
      let d, j = i
      if (k.leaf && CLOSE[k.s]) {
        let depth = 0
        for (j = i + 1; j < kids.length; j++) { if (kids[j].leaf && kids[j].s === CLOSE[k.s]) break }
        d = j < kids.length ? region(k, kids.slice(i + 1, j), kids[j]) : leafDoc(k)
        if (j >= kids.length) j = i
      } else d = doc(k)
      if (i > 0) {
        const g = logical && (k.s === '&&' || k.s === '||') ? line : gap(k)
        const nl = isNl(k)
        const p = kids[i - 1]
        const fs = first(k).s
        const plain = n.type === 'source_file' || p.type === 'attribute' || isC(p) && !cont || lead(first(k)) && first(k).end === P.leaves[first(k).i + 1]?.start || fs === 'else' || fs === 'catch' || (k.type === 'block') || fs === '{'
          // The compiler reads a closure on a line of its own as the next statement, not as an argument of the call.
          || k.type === 'closure' && n.type === 'call_block_expr'
        if ((nl && !plain || g === line) && chain && !cont) { cont = [g, d]; out.push(indent(cont)); out = cont }
        else if (nl && !plain && !chain) out.push(indent([g, d]))
        else out.push(g, d)
      } else out.push(d)
      at[i] = head.length - 1; docs[i] = d
      i = j
    }
    if (n.type === 'binary_expr' && logical) return group(head)
    if (n.type === 'binary_expr') return comparison(kids, head, docs) ?? head
    if (n.type === 'fn_item') signatureDoc(kids, head, at, docs)
    if (COMPOUND.has(n.type) && !(n.type === 'if_expr' && n.parent?.type === 'if_expr')) return hug(group(head, { shouldBreak: hb(head) }), group(head, { shouldBreak: true }))
    const t = head.at(-1)
    if (t && typeof t === 'object' && HUG.has(t)) HUG.set(head, [...head.slice(0, -1), HUG.get(t)])
    return head
  }
  const items = xs => { // split by commas; null when some separator is missing
    const r = [[]]
    for (const k of xs) { if (k.leaf && k.s === ',') r.push([]); else r.at(-1).push(k) }
    if (r.at(-1).length === 0) r.pop()
    return r
  }
  const ITEM1 = new Set(['call_expr','generic_call_expr','parameters','list_expr','tuple_expr','tuple_type','fn_type','construct_expr','match_expr','brace_list','attribute','closure_type','struct_item','enum_item','catch_expr','try_expr','variant'])
  const TRAIL = new Set(['call_expr','generic_call_expr','parameters','list_expr','construct_expr','brace_list','provide_expr','attribute'])
  const hasBrace = n => n.leaf ? n.s === '{' : n.kids.some(hasBrace)
  function inner(xs, split) { // region contents following the source's own line structure
    const out = []
    xs.forEach((k, i) => { if (i) out.push(split && xs[i - 1].leaf && xs[i - 1].s === ',' && !isNl(k) && !isC(k) ? hardline : gap(k)); out.push(doc(k)) })
    return out
  }
  const stripBlank = g => Array.isArray(g) && g[0] === hardline ? hardline : g
  function region(o, xs, c) {
    const pt = o.parent.type, br = o.s === '{'
    if (!xs.length) return isNl(c) && !br ? [o.s, c.s] : [o.s, c.s]
    const comments = hasC(xs)
    // `{ a, b =>` header stays on the opening line
    if (br) {
      const ai = pt === 'block' ? xs.findIndex(k => k.leaf && k.s === '=>') : -1
      let hd = '', body = xs
      if (ai >= 0 && !xs.slice(0, ai + 1).some(k => isNl(k) || isC(k))) {
        hd = [' ', ...inner(xs.slice(0, ai + 1))]; body = xs.slice(ai + 1)
        if (!body.length) return [o.s, hd, ' ', c.s]
      }
      const clause = isClause(o.parent) && !comments && items(body).every(g => g.length && !g.slice(1).some(isNl))
      const clauseComma = clause && body.at(-1).leaf && body.at(-1).s === ','
      if (clauseComma) body = body.slice(0, -1)
      const multi = !clause && (body.some(isNl) || (isNl(c)) || isC(body.at(-1)))
      const nog = (pt === 'try_expr' || pt === 'block' && COMPOUND.has(o.parent.parent?.type))
      for (let i = 1; i < body.length; i++) {
        const sm = pt === 'block' && last(body[i - 1])
        if (!sm || !sm.soft) continue
        if (multi) { sm.dead = true; first(body[i]).nl ||= 1 } else sm.inline = true
      }
      if (multi) { const d = [o.s, hd, indent([hardline, inner(body, pt !== 'block' && pt !== 'needs_clause')]), hardline, c.s]; return hug(d, d) }
      if (pt === 'provide_expr' && items(body).length < 2 || pt === 'construct_expr' && isPattern(o.parent)) return [o.s, ' ', inner(body), ' ', c.s]
      // one line in the source: keep if it fits, else one item per line
      const out = []
      let ok = true
      body.forEach((k, i) => {
        const pv = body[i - 1]
        if (i) {
          if (pv.leaf && pv.s === ',') out.push(line)
          else if (pt === 'block' && last(pv).soft) out.push(line)
          else { if (pt === 'block') ok = false; out.push(gap(k)) }
        }
        out.push(doc(k))
      })
      const tr = TRAIL.has(pt) && ok && !(body.at(-1).leaf && body.at(-1).s === ',') && !/^\.\.$/.test(first(body.at(-1)).s) || clauseComma ? ifBreak(',', '') : ''
      const d = [o.s, hd, indent([line, out]), tr, line, c.s]
      return nog ? d : hug(group(d, { shouldBreak: hb(d) }), group(d, { shouldBreak: true }))
    }
    const srcNl = xs.some(isNl) || isNl(c)
    const it = items(xs)
    const reflow = !comments && ITEM1.has(pt) && it.every(g => g.length === 1) && !(pt === 'list_expr' && srcNl) && !(pt === 'list_expr' && xs[0].type === 'comprehension')
    if (!reflow) {
      if (!srcNl && !comments) { const d = [o.s, inner(xs), c.s]; return d }
      const sep = pt === 'list_expr' && it.length > 1 && it.every(g => g.filter(k => !isC(k)).length === 1)
      const g0 = isNl(xs[0]) || sep ? hardline : ''
      const split = sep && xs.some(hasBrace)
      const d = [o.s, indent([g0, inner(xs, split)]), sep || isNl(c) || isC(xs.at(-1)) ? hardline : '', c.s]
      return pt === 'list_expr' && xs[0].type !== 'comprehension' ? hug(d, d) : d
    }
    const ds = it.map(g => doc(g[0]))
    const hadTrail = xs.at(-1).leaf && xs.at(-1).s === ','
    const keep = hadTrail && !TRAIL.has(pt) ? ',' : ''
    const spreadLast = first(it.at(-1)[0]).s === '..'
    if (pt === 'call_expr' && isPattern(o.parent)) return [o.s, join(', ', ds), keep, c.s]
    if (ds.length === 1 && pt === 'tuple_expr') {
      const d = [o.s, ds[0], keep, c.s], h = HUG.get(ds[0])
      return h ? hug(d, [o.s, h, keep, c.s]) : d
    }
    const tr = TRAIL.has(pt) && !spreadLast ? ifBreak(',', '') : keep
    const sep = [',', line]
    if (pt === 'list_expr' && it.length > 4 && it.every(g => first(g[0]).type === 'number' && last(g[0]) === first(g[0]))) {
      const parts = []; ds.forEach((d, i) => { if (i) parts.push(line); parts.push(i < ds.length - 1 ? [d, ','] : d) })
      const f = br => group([o.s, indent([softline, fill(parts)]), tr, softline, c.s], { shouldBreak: br })
      return hug(f(false), f(true))
    }
    const full = br => group([o.s, indent([softline, join(sep, ds)]), tr, softline, c.s], { shouldBreak: br })
    if (SPREAD.has(o.parent) || ds.slice(0, -1).some(hb)) return full(true)
    const h = HUG.get(ds.at(-1))
    const flatD = d => [o.s, join(', ', [...ds.slice(0, -1), d]), keep, c.s]
    if (pt === 'list_expr') return hug(full(false), full(true))
    const L = ds.at(-1)
    if (hb(L)) { if (!h) return full(true); const f = flatD(L); return hug(conditionalGroup([NOFIT, f, flatD(h), full(true)]), f) }
    return h ? hug(conditionalGroup([flatD(L), flatD(h), full(true)]), flatD(h)) : full(false)
  }
  const isPattern = n => {
    for (let p = n.parent; p; n = p, p = p.parent) {
      if (p.type === 'match_arm' || p.type === 'catch_arm') return p.kids[0] === n
      if (p.type === 'binary_expr' && p.kids[1]?.s === 'is') return p.kids[2] === n
      if (p.type === 'block' || p.type === 'statement' || p.type === 'source_file') return false
    }
    return false
  }
  const d2 = doc(root)
  let { formatted } = pdoc.printer.printDocToString([d2, hardline], { printWidth: width, tabWidth: 4, useTabs: false, endOfLine: 'lf' })
  return formatted.replace(/^\n+/, '').replace(/\n+$/, '\n')
}
// ---- checks -------------------------------------------------------------
const KEEPCOMMA = new Set(['tuple_expr','tuple_type','variant','quote_expr'])
export function signature(P) {
  const out = [], cm = []
  const go = n => {
    if (isC(n)) { cm.push(n.s); return }
    if (n.leaf) { if ((n.s === ',' && !KEEPCOMMA.has(n.parent.type)) || n.s === ';') return; out.push(n.s); return }
    out.push('(' + n.type); for (const k of n.kids) go(k); out.push(')')
  }
  go(P.root)
  return { code: out.join('\u0001'), comments: cm.join('\u0001') }
}
// Independent rule check: every changed line break must sit where the compiler ignores it.
export function breaks(A, B) {
  const strip = P => { const r = []; let nl = false, semi = false, comma = false
    for (const l of P.leaves) { nl ||= l.nl > 0; const g = l.i > 0 && glued(P.leaves[l.i - 1], l)
      if (isC(l)) { nl = true; continue }
      if (l.s === ';') { semi = true; continue } if (l.s === ',') { comma = true; continue }
      r.push({ s: l.s, g, nl, semi, comma, p: l.parent.type, pp: l.parent.parent?.type }); nl = semi = comma = false }
    return r }
  const a = strip(A), b = strip(B), bad = []
  if (a.length !== b.length) return ['token count']
  for (let i = 1; i < a.length; i++) {
    const p = a[i - 1].s, x = a[i], y = b[i]
    if (x.g !== y.g) bad.push(`tag spacing before ${x.s}`)
    if (x.nl !== y.nl) {
      const ok = '([{'.includes(p) || ')]}'.includes(x.s) || (x.comma && y.comma) || p === '=>' || ((COMPARE.has(x.s) || /^(&&|[|][|])$/.test(x.s)) && x.p === 'binary_expr' && y.nl) || (x.semi && y.nl)
        || (x.p === 'needs_clause' && x.s === 'needs') || (x.p === 'fails_clause' && x.s === 'fails') || (x.s === '{' && x.p === 'block' && x.pp === 'fn_item')
      if (!ok) bad.push(`${p} ⏎ ${x.s} (${x.p}) ${x.nl}->${y.nl}`)
    }
    if (x.semi && !y.semi && !(semiSafe({ s: x.s }) && (y.nl || x.s === '}'))) bad.push(`; dropped before ${x.s}`)
    if (!x.semi && y.semi) bad.push('; added')
  }
  return bad
}
