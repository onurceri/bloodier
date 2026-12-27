// What a file declares, and where a name appears in it. Works on files with syntax errors too.
import { withTree } from './formatter.mjs'

const plain = s => s.replace(/r#/g, '')
const NAMES = new Set(['identifier', 'raw_identifier'])

/** Top-level declarations by the compiler's name for them. Lines and columns start at 0. */
export function findSymbols(src) {
  return withTree(src, root => {
    let namespace = ''
    const out = []
    for (const n of root.namedChildren) {
      if (n.type === 'namespace_item') { namespace = plain(n.namedChildren.filter(k => NAMES.has(k.type)).map(k => k.text).join('.')); continue }
      const parts = n.childrenForFieldName('name').filter(k => k.type !== '.')
      if (!parts.length) continue
      const last = parts.at(-1)
      let name = plain(parts.map(k => k.text).join('.'))
      if (n.type === 'test_item') try { name = JSON.parse(last.text) } catch { name = last.text.slice(1, -1) }
      out.push({
        name: namespace ? `${namespace}.${name}` : name, kind: n.type.replace(/_item$/, ''),
        line: n.startPosition.row, endLine: n.endPosition.row,
        at: { line: last.startPosition.row, start: last.startPosition.column, end: last.endPosition.column },
      })
    }
    return out
  })
}

/** Where `word` is used as a name: not in comments or plain text, but also inside `"${..}"`. */
export function findName(src, word) {
  return withTree(src, root => {
    const out = []
    const c = root.walk()
    const visit = () => {
      do {
        const interpolated = c.nodeType === 'interpolation_name'
        if ((NAMES.has(c.nodeType) || interpolated) && plain(c.nodeText).replace(/^\$/, '') === word) {
          out.push({ line: c.startPosition.row, start: c.startPosition.column + (interpolated ? 1 : 0), end: c.endPosition.column })
        }
        if (c.gotoFirstChild()) { visit(); c.gotoParent() }
      } while (c.gotoNextSibling())
    }
    visit()
    c.delete()
    return out
  })
}

const samePos = (a, b) => a.line === b.line && a.character === b.character
const spanOf = n => ({
  start: { line: n.startPosition.row, character: n.startPosition.column },
  end: { line: n.endPosition.row, character: n.endPosition.column },
})

/** Nested AST ranges around each position, innermost first, with duplicate spans collapsed. */
export function selectionRanges(src, positions) {
  return withTree(src, root => positions.map(({ line, character }) => {
    const out = []
    for (let n = root.descendantForPosition({ row: line, column: character }); n; n = n.parent) {
      const s = spanOf(n)
      const prev = out.at(-1)
      if (!prev || !samePos(prev.start, s.start) || !samePos(prev.end, s.end)) out.push(s)
    }
    return out
  }))
}

const COMMENTS = new Set(['line_comment', 'block_comment', 'doc_comment'])
const STRINGS = new Set(['string', 'raw_string', 'byte_string', 'block_string', 'char', 'c_string'])
const EXPR_NODES = new Set(['primary', 'identifier', 'raw_identifier', 'number', 'boolean', 'string', 'raw_string', 'byte_string', 'block_string', 'char', 'c_string', 'tuple_expr', 'array_expr', 'struct_expr', 'parenthesized_expr'])
const isExpr = n => n.type.endsWith('_expr') || EXPR_NODES.has(n.type)

function lineOffset(src, line) {
  let offset = 0
  for (let i = 0; i < line; i++) {
    const nl = src.indexOf('\n', offset)
    if (nl < 0) return -1
    offset = nl + 1
  }
  return offset
}

/** Expression immediately before `.<prefix>` at `(line, character)`, or null when postfix does not apply. */
export function postfixTarget(src, line, character) {
  const startOfLine = lineOffset(src, line)
  if (startOfLine < 0) return null
  const before = src.slice(startOfLine, startOfLine + character)
  const m = /\.(\w*)$/.exec(before)
  if (!m) return null
  const dotCol = character - m[0].length
  if (dotCol <= 0) return null
  const prevChar = before[dotCol - 1]
  if (/[\s.([,{;=:+*/!?<>&|\-]/.test(prevChar)) return null
  const dotOffset = startOfLine + dotCol
  const patched = src.slice(0, dotOffset) + ' '.repeat(m[0].length) + src.slice(dotOffset + m[0].length)
  return withTree(patched, root => {
    const leaf = root.descendantForPosition({ row: line, column: dotCol - 1 })
    if (!leaf) return null
    let inInterpolation = false
    for (let p = leaf; p; p = p.parent) {
      if (COMMENTS.has(p.type)) return null
      if (p.type === 'interpolation_expression') inInterpolation = true
      if (STRINGS.has(p.type) && !inInterpolation && (p.endPosition.row > line || p.endPosition.column > dotCol)) return null
    }
    let best = null
    for (let n = leaf; n; n = n.parent) {
      if (n.endPosition.row !== line || n.endPosition.column !== dotCol) break
      if (n.type === 'statement' || n.type === 'let_statement' || n.type === 'block' || n.type === 'argument' || n.type === 'source_file' || n.type.endsWith('_item')) break
      if (isExpr(n)) best = n
    }
    if (!best || best.hasError) return null
    const parent = best.parent
    const standalone = parent?.type === 'statement' && parent.startPosition.row === best.startPosition.row && parent.startPosition.column === best.startPosition.column
    return {
      expr: best.text,
      prefix: m[1],
      start: { line: best.startPosition.row, character: best.startPosition.column },
      dot: { line, character: dotCol },
      end: { line, character },
      standalone,
    }
  })
}

/** Call sites inside `[fromLine, toLine]` with their callee text and final identifier spot. */
export function findCalls(src, fromLine, toLine) {
  return withTree(src, root => {
    const out = []
    const lastIdent = n => {
      if (NAMES.has(n.type)) return n
      for (let i = n.namedChildren.length - 1; i >= 0; i--) {
        const hit = lastIdent(n.namedChildren[i])
        if (hit) return hit
      }
      return null
    }
    const visit = n => {
      if (n.endPosition.row < fromLine || n.startPosition.row > toLine) return
      if (n.type === 'call_expr' && n.startPosition.row >= fromLine && n.endPosition.row <= toLine) {
        const fn = n.namedChildren[0]
        const id = fn && lastIdent(fn)
        if (fn && id) {
          out.push({
            callee: plain(fn.text),
            word: plain(id.text),
            at: { line: id.startPosition.row, start: id.startPosition.column, end: id.endPosition.column },
          })
        }
      }
      for (const child of n.namedChildren) visit(child)
    }
    visit(root)
    return out
  })
}
