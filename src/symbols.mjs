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
