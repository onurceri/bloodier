import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
// @ts-ignore plain JavaScript module
import { init, format, formatRanges, lineChanges } from '../src/formatter.mjs'
// @ts-ignore plain JavaScript module
import { findName, findSymbols } from '../src/symbols.mjs'
import { firstLine, readLints, unusedLocal } from '../src/lints'
import { arrange, complete, readNames } from '../src/names'

beforeAll(() => init('dist/web-tree-sitter.wasm', 'dist/tree-sitter-blood.wasm'))

test('symbols carry the compiler\'s names and the place of the name', () => {
  const src = 'namespace a.b\n\n/// Doc.\npub fn Point.sum<T>(p: Point) -> u64 { p.x }\nstruct r#test { a: u64 }\ntest "says \\"hi\\"" {}\nnamespace c;\nconst N: u64 = 1\n'
  expect(findSymbols(src).map((s: any) => [s.name, s.kind, s.at.line, s.at.start, s.at.end])).toEqual([
    ['a.b.Point.sum', 'fn', 3, 13, 16], ['a.b.test', 'struct', 4, 7, 13], ['a.b.says "hi"', 'test', 5, 5, 18], ['c.N', 'const', 7, 6, 7],
  ])
})
test('a name is found in code and interpolation, not in comments or text', () => {
  const src = 'namespace a\nfn f() { // add\n    let é = "ü add $add ${add(1)}"\n    x.add(added)\n}\n'
  expect(findName(src, 'add')).toEqual([{ line: 2, start: 20, end: 23 }, { line: 2, start: 26, end: 29 }, { line: 3, start: 6, end: 9 }])
})

const UGLY = 'namespace a\nfn f( ) {\n    let x:u64=1\n    let y:u64=2\n}\n\nfn g( ) {}\n'
test('only the selected lines are formatted', () => {
  expect(formatRanges(UGLY, [{ start: 3, end: 3 }])).toBe(UGLY.replace('y:u64=2', 'y: u64 = 2'))
  expect(formatRanges(UGLY, [{ start: 6, end: 6 }])).toBe(UGLY.replace('g( )', 'g()'))
  expect(formatRanges(UGLY, [{ start: 5, end: 5 }])).toBe(UGLY)
  expect(formatRanges(UGLY, [{ start: 0, end: 99 }])).toBe(format(UGLY))
  expect(formatRanges(UGLY.replace(/\n/g, '\r\n'), [{ start: 6, end: 6 }])).toBe(UGLY.replace('g( )', 'g()').replace(/\n/g, '\r\n'))
  expect(formatRanges('fn f( {\n', [{ start: 0, end: 0 }])).toBeNull()
})
test('every single line of a messy file formats safely or not at all', () => {
  const src = readFileSync('test/messy.blood', 'utf8'), full = format(src)
  src.split('\n').forEach((_, i) => { const r = formatRanges(src, [{ start: i, end: i }]); if (r != null) expect(format(r)).toBe(full) })
})
test('line changes rebuild the new text', () => {
  const a = 'a b c d e f'.split(' '), b = 'a x c e f g'.split(' '), out = a.slice()
  const changes = lineChanges(a, b)
  expect(changes.length).toBe(3)
  for (const c of changes.reverse()) out.splice(c.from, c.to - c.from, ...b.slice(c.newFrom, c.newTo))
  expect(out).toEqual(b)
  expect(lineChanges(a, a)).toEqual([])
})

test('lints are read, placed by byte and offered a rename only when it is enough', () => {
  const text = 'fn f() {\n    let é = 1\n    let unused: u64 = 3\n    é\n}\n'
  const from = Buffer.from(text.slice(0, text.indexOf('let unused'))).length, to = Buffer.from(text).length - 2
  const finding = { rule: 'unused_local', severity: 'warning', def_name: 'a.f', message: 'local binding `unused` is never read', suggestion: 's', fixable: false, span: { file: 'a.blood', byte_lo: from, byte_hi: to } }
  const [f, whole] = readLints(JSON.stringify({ findings: [finding, { ...finding, span: undefined, severity: 'advice', fixable: true }] }))!
  expect(whole).toMatchObject({ at: undefined, whole: true, fixable: true, warning: false })
  expect(f.whole).toBe(false)
  // Since 0.0.25 a finding about a whole symbol has a range too.
  expect(readLints(JSON.stringify({ schema_version: 1, findings: [{ ...finding, site: { kind: 'whole' } }] }))![0]).toMatchObject({ whole: true, at: { from, to } })
  expect(text.slice(...firstLine(text, from, to))).toBe('let unused: u64 = 3')
  expect(unusedLocal(f, text)).toBe(text.indexOf('unused'))
  const assigned = text.replace('    é\n', '    unused = 4\n')
  expect(unusedLocal({ ...f, at: { ...f.at!, to: Buffer.from(assigned).length - 2 } }, assigned)).toBeUndefined()
  expect(unusedLocal(whole, text)).toBeUndefined()
  expect(readLints('{"ok":false,"diagnostics":["[load] .."]}')).toBeUndefined()
  expect(readLints('usage')).toBeUndefined()
})

test('completion follows paths, the namespace and the prelude', () => {
  const sig = (name: string, kind = 'fn', sig = `pub ${kind} ${name}`) => ({ name, kind, sig })
  const std = readNames(JSON.stringify({ sigs: [sig('std.json.encode'), sig('std.json.Bad', 'struct'), sig('std.json.Eq_for_Bad', 'impl'), sig('std.hidden', 'fn', 'fn std.hidden'), sig('std.Vec', 'struct'), sig('std.Vec.r#to_str')] }), true)!
  const names = arrange(std, readNames(JSON.stringify({ sigs: [sig('shop.cart.Line', 'struct'), sig('shop.cart.Line.total'), sig('shop.main')] }))!)
  const at = (code: string, rest = '') => complete(names, `namespace shop.cart\nfn f() {\n    ${code}`, rest).map(e => e.label)
  expect(at('std.')).toEqual(['json', 'Vec'])
  expect(at('std.json.en')).toEqual(['encode', 'Bad'])
  expect(at('Vec.')).toEqual(['to_str'])
  expect(at('Line.')).toEqual(['total'])
  expect(at('shop.')).toEqual(['cart', 'main'])
  expect(at('value.')).toEqual([])
  expect(at('f(x).')).toEqual([])
  expect(at('// st')).toEqual([])
  expect(at('12')).toEqual([])
  const all = at('let total_price = 1\n    to', ' + later_name')
  for (const n of ['Line', 'std', 'shop', 'Vec', 'match', 'u64', 'total_price', 'later_name']) expect(all).toContain(n)
  expect(all).not.toContain('to')
  expect(new Set(all).size).toBe(all.length)
  expect(readNames('{"ok":false}')).toBeUndefined()
})

test('problem matchers read what the compiler prints', () => {
  const [errors, lints] = JSON.parse(readFileSync('package.json', 'utf8')).contributes.problemMatchers.map((m: any) => new RegExp(m.pattern.regexp))
  expect(errors.exec("[check] rejected type_mismatch: found `?0`; annotate it (hello.main) at hello/main.blood:21:14 (expr 2)")!.slice(1)).toEqual(['type_mismatch', 'found `?0`; annotate it (hello.main)', 'hello/main.blood', '21', '14'])
  expect(errors.exec('[load] rejected old_syntax: `let mut` was removed (hello/main.blood) at hello/main.blood:11:9')!.slice(3)).toEqual(['hello/main.blood', '11', '9'])
  expect(lints.exec('hello/main.blood:14:5: warning lint[unused_local] (hello.loopy): local binding `unused` is never read | fix: x')!.slice(1, 6)).toEqual(['hello/main.blood', '14', '5', 'warning', 'unused_local'])
})
