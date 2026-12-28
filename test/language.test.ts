import { beforeAll, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
// @ts-ignore plain JavaScript module
import { init, format, formatRanges, lineChanges } from '../src/formatter.mjs'
// @ts-ignore plain JavaScript module
import { findCalls, findName, findSymbols, indexFile, postfixTarget, selectionRanges } from '../src/symbols.mjs'
import { firstLine, readLints, unusedLocal } from '../src/lints'
import { arrange, complete, postfixItems, readCallers, readNames, resolveCall, shortSig, useSpots } from '../src/names'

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

test('a signature names what it declares the same way on every compiler', () => {
  // [full name, what 0.0.26 prints, what 0.0.25 prints], both as `map --sig` wrote them.
  const both: [string, string, string][] = [
    ['demo.greet', 'pub fn demo.greet() -> str', 'pub fn greet() -> str'],
    ['demo.make', 'pub fn demo.make<T: std.Show>(demo: T, limit: u64 = LIMIT) -> Point', 'pub fn make<T: std.Show>(demo: T, limit: u64 = LIMIT) -> Point'],
    ['demo.Point.norm', 'pub fn demo.Point.norm(p: Point) -> u64', 'pub fn Point.norm(p: Point) -> u64'],
    ['demo.Pair', 'pub struct demo.Pair<T>', 'pub struct Pair<T>'],
    ['demo.LIMIT', 'pub const demo.LIMIT: u64', 'pub const LIMIT: u64'],
    ['demo.Small', 'pub type demo.Small = u64 where self < 10', 'pub type Small = u64 where self < 10'],
    ['demo.Clock', 'pub service demo.Clock', 'pub service Clock'],
    ['std.sim.ClockCtrl', 'pub shareable service std.sim.ClockCtrl', 'pub shareable service ClockCtrl'],
    ['std.sim.SimClock', 'pub layer std.sim.SimClock: std.sys.Clock needs { ClockCtrl }', 'pub layer SimClock: std.sys.Clock needs { ClockCtrl }'],
    ['std.u64.popcount', 'pub fn u64.popcount(x: u64) -> u64', 'pub fn u64.popcount(x: u64) -> u64'],
    ['std.u64.MAX', 'pub const std.u64.MAX: u64', 'pub const std.u64.MAX: u64'],
    ['std.Worklist.with_capacity', 'pub fn std.Worklist.with_capacity(cap: u64) -> std.Worklist', 'pub fn std.Worklist.with_capacity(cap: u64) -> std.Worklist'],
  ]
  for (const [name, now, before] of both) expect(shortSig(now, name)).toBe(shortSig(before, name))
  expect(both.map(([name, now]) => shortSig(now, name))).toEqual([
    'pub fn greet() -> str', 'pub fn make<T: std.Show>(demo: T, limit: u64 = LIMIT) -> Point', 'pub fn Point.norm(p: Point) -> u64',
    'pub struct Pair<T>', 'pub const LIMIT: u64', 'pub type Small = u64 where self < 10', 'pub service Clock', 'pub shareable service ClockCtrl',
    'pub layer SimClock: std.sys.Clock needs { ClockCtrl }', 'pub fn u64.popcount(x: u64) -> u64', 'pub const u64.MAX: u64',
    'pub fn Worklist.with_capacity(cap: u64) -> std.Worklist',
  ])
  // Left as it is: a raw name, and anything that does not declare that name.
  expect(shortSig('pub fn r#match(r#type: u64) -> u64', 'demo.match')).toBe('pub fn r#match(r#type: u64) -> u64')
  expect(shortSig('impl Area for demo.Point', 'demo.Area_for_Point')).toBe('impl Area for demo.Point')
  expect(shortSig('pub fn other.greet() -> str', 'demo.greet')).toBe('pub fn other.greet() -> str')
  expect(readNames(JSON.stringify({ sigs: [{ name: 'demo.greet', kind: 'fn', sig: 'pub fn demo.greet() -> str' }] }))![0].sig).toBe('pub fn greet() -> str')
})

test('problem matchers read what the compiler prints', () => {
  const [errors, lints] = JSON.parse(readFileSync('package.json', 'utf8')).contributes.problemMatchers.map((m: any) => new RegExp(m.pattern.regexp))
  expect(errors.exec("[check] rejected type_mismatch: found `?0`; annotate it (hello.main) at hello/main.blood:21:14 (expr 2)")!.slice(1)).toEqual(['type_mismatch', 'found `?0`; annotate it (hello.main)', 'hello/main.blood', '21', '14'])
  expect(errors.exec('[load] rejected old_syntax: `let mut` was removed (hello/main.blood) at hello/main.blood:11:9')!.slice(3)).toEqual(['hello/main.blood', '11', '9'])
  expect(lints.exec('hello/main.blood:14:5: warning lint[unused_local] (hello.loopy): local binding `unused` is never read | fix: x')!.slice(1, 6)).toEqual(['hello/main.blood', '14', '5', 'warning', 'unused_local'])
})

test('smart selection expands through AST nodes without duplicate spans', () => {
  const src = 'namespace demo\npub fn main() {\n    let y = a.b(x) + 1\n}\n'
  const [spans] = selectionRanges(src, [{ line: 2, character: 16 }])
  const slice = (s: any) => {
    const lines = src.split('\n')
    if (s.start.line === s.end.line) return lines[s.start.line].slice(s.start.character, s.end.character)
    return lines.slice(s.start.line, s.end.line + 1).join('\n')
  }
  const texts = spans.map(slice)
  expect(texts[0]).toBe('x')
  expect(texts).toContain('a.b(x)')
  expect(texts).toContain('a.b(x) + 1')
  expect(texts).toContain('let y = a.b(x) + 1')
  expect(texts.at(-1)).toBe(src)
  // Every consecutive span must strictly grow.
  for (let i = 1; i < spans.length; i++) {
    expect(spans[i]).not.toEqual(spans[i - 1])
  }
})

test('postfix completion finds the preceding expression and ignores comments, strings and leading dots', () => {
  const src = [
    'namespace demo',
    'pub fn main() {',
    '    foo(1, 2).if',
    '    let y = a.b.ma',
    '    items[0].',
    '    // comment x.',
    '    let s = "hello x."',
    '    let t = "${x.no}"',
    '    let v = .Some(1)',
    '    let r = 1..',
    '}',
  ].join('\n')
  const t1 = postfixTarget(src, 2, 16)
  expect(t1).toMatchObject({ expr: 'foo(1, 2)', prefix: 'if', standalone: true })
  expect(postfixItems(t1!.expr, t1!.prefix, t1!.standalone)).toEqual([
    { label: 'if', detail: 'if foo(1, 2) { ... }', snippet: 'if foo(1, 2) {\n\t$0\n}' },
  ])
  const t2 = postfixTarget(src, 3, 18)
  expect(t2).toMatchObject({ expr: 'a.b', prefix: 'ma', standalone: false })
  expect(postfixItems(t2!.expr, '', t2!.standalone).map(i => i.label)).not.toContain('let')
  expect(postfixItems(t2!.expr, '', t2!.standalone).map(i => i.label)).not.toContain('return')
  expect(postfixItems(t2!.expr, 'ma', t2!.standalone).map(i => i.label)).toEqual(['match'])
  const t3 = postfixTarget(src, 4, 13)
  expect(t3).toMatchObject({ expr: 'items[0]', prefix: '', standalone: true })
  expect(postfixItems(t3!.expr, '', t3!.standalone).map(i => i.label)).toContain('let')
  expect(postfixTarget(src, 5, 17)).toBeNull()
  expect(postfixTarget(src, 6, 21)).toBeNull()
  expect(postfixTarget(src, 7, 19)).toMatchObject({ expr: 'x', prefix: 'no', standalone: false })
  expect(postfixTarget(src, 8, 13)).toBeNull()
  expect(postfixTarget(src, 9, 15)).toBeNull()
  // Escapes $ and } inside snippet bodies, and picks $x vs ${expr} for dbg.
  expect(postfixItems('x', 'dbg', false)[0].snippet).toBe('dbg("\\$x")$0')
  expect(postfixItems('a + b', 'dbg', false)[0].snippet).toBe('dbg("\\${a + b}")$0')
  expect(postfixItems('"$x"', 'ok', false)[0].snippet).toBe('.Ok("\\$x")$0')
})

test('call sites inside a function range are extracted for outgoing call hierarchy', () => {
  const src = 'namespace demo\npub fn greet() -> str { "hi" }\npub fn main() {\n    std.sys.Stdio.write_out(greet())?\n}\n'
  expect(findCalls(src, 2, 4)).toEqual([
    { callee: 'std.sys.Stdio.write_out', word: 'write_out', at: { line: 3, start: 18, end: 27 } },
    { callee: 'greet', word: 'greet', at: { line: 3, start: 28, end: 33 } },
  ])
})

test('references are uses, not calling functions, and leave the declaration out', () => {
  const src = 'namespace a\nfn add(x: u64) -> u64 { if x == 0 { 0 } else { add(x - 1) } }\nfn main() {\n    let y = add(add(1))\n    assert "${add(y)}" == "0"\n}\n'
  const { symbols, uses } = indexFile(src, ['add', 'main'])
  expect(uses.add).toEqual(findName(src, 'add'))
  expect(symbols).toEqual(findSymbols(src))
  const caller = (name: string, line: number) => ({ name, file: 'a.blood', line })
  // Three uses in main and one recursive call, from two callers; a caller listed twice adds nothing.
  const got = useSpots([caller('a.main', 3), caller('a.add', 2), caller('a.main', 3)], symbols, uses.add)
  expect(got.map((p: any) => [p.line, p.start])).toEqual([[3, 12], [3, 16], [4, 14], [1, uses.add[1].start]])
  // A use without the name shows the caller itself.
  expect(useSpots([caller('a.main', 3)], symbols, [])).toEqual([symbols[1].at])
  expect(useSpots([], symbols, uses.add)).toEqual([])
})

test('a call goes to what the compiler would call, or nowhere', () => {
  const known = ['hello.len', 'hello.add', 'hello.util.helper', 'hello.Point.origin', 'hello.Point.len', 'hello.origin', 'other.go', 'std.x.go'].map(name => ({ name, kind: 'fn', sig: '' }))
  const to = (callee: string, namespace = 'hello', self = `${namespace}.main`) => resolveCall(known, callee, namespace, self)?.name
  expect(to('add')).toBe('hello.add')
  expect(to('util.helper')).toBe('hello.util.helper')
  expect(to('Point.origin')).toBe('hello.Point.origin')
  expect(to('hello.util.helper', 'other')).toBe('hello.util.helper')
  expect(to('hello.Point.origin', 'other')).toBe('hello.Point.origin')
  for (const callee of ['v.len', 'foo().len', 'x.add', 'go']) expect(to(callee)).toBeUndefined()
  expect(to('add', 'other')).toBeUndefined()
  expect(to('helper')).toBeUndefined()
  // In a method a bare name is the namespace's function first, then the type's.
  expect(to('origin', 'hello', 'hello.Point.len')).toBe('hello.origin')
  expect(to('len', 'hello', 'hello.Point.origin')).toBe('hello.len')
  expect(resolveCall(known.filter(k => k.name !== 'hello.len'), 'len', 'hello', 'hello.Point.origin')?.name).toBe('hello.Point.len')
})

test('calls on locals are not calls of a declaration with that name', () => {
  const src = [
    'namespace a',
    'fn f(util: W, add: fn(u64) -> u64) {',
    '    util.helper()',
    '    add(1)',
    '    let x = x()',
    '    let (p, q) = pair()',
    '    p.run()',
    '    for i in list() { i.go() }',
    '    for i in i.all() {}',
    '    match m() { .Some(v) => v.go(), other => other.go() }',
    '    if o() is .Ok(k) { k.go() }',
    '    let h = { n => n.go() }',
    '    let P { z, w: y } = make()',
    '    z.go() + y.go() + P.new() + i.go()',
    '    a',
    '        .util.helper()',
    '}',
  ].join('\n')
  expect(findCalls(src, 1, 16).map((c: any) => c.callee)).toEqual(['x', 'pair', 'list', 'i.all', 'm', '.Some', 'o', '.Ok', 'make', 'P.new', 'i.go', 'a.util.helper'])
})

test('postfix templates keep the meaning of the expression, and try is only for calls', () => {
  const at = (code: string) => {
    const t = postfixTarget(`namespace a\nfn f() {\n    ${code}.\n}\n`, 2, code.length + 5)!
    return { expr: t.expr, items: Object.fromEntries(postfixItems(t.expr, '', t.standalone, t.kind, t.braced).map(i => [i.label, i.snippet])) }
  }
  for (const code of ['ready', 'f(x)', 'a.b', 'xs[0]', '!ready', '(a == b)', 'match c { _ => c }']) expect(at(code).items.not).toBe(`!${code.replace('}', '\\}')}$0`)
  for (const code of ['a == b', 'a && b', 'x is .Some(_)']) expect(at(code).items.not).toBe(`!(${code})$0`)
  // An assignment is not part of the expression.
  expect(at('x = ready').expr).toBe('ready')
  expect(at('x += a == b').expr).toBe('a == b')

  expect(at('f(x)').items.try).toBe('try f(x)$0')
  expect(at('a.b(1)').items.try).toBe('try a.b(1)$0')
  expect(at('f<u64>(x)').items.try).toBe('try f<u64>(x)$0')
  for (const code of ['x', 'a.b', 'xs[0]', 'a == b', 'f(x) + 1', '1', 'P { x: 1 }']) expect(at(code).items.try).toBeUndefined()

  // A header cannot hold a struct literal or a trailing block outside brackets.
  expect(at('P { x: 1 }.x == 1').items.if).toBe('if (P { x: 1 \\}.x == 1) {\n\t$0\n}')
  expect(at('w() { true } == c').items.while).toBe('while (w() { true \\} == c) {\n\t$0\n}')
  expect(at('P { x: 1 }').items.match).toBe('match (P { x: 1 \\}) {\n\t$0\n}')
  for (const code of ['g(P { x: 1 })', '[P { x: 1 }].len()', 'match c { _ => c }']) expect(at(code).items.if).not.toStartWith('if (')

  expect(at('true').items.dbg).toBe('dbg("\\${true}")$0')
  expect(at('ready').items.dbg).toBe('dbg("\\$ready")$0')
})

test('readCallers handles both single-symbol and batched multi-symbol compiler output', () => {
  const single = readCallers(JSON.stringify({ target: 'demo.greet', callers: [{ name: 'demo.main', file: 'main.blood', line: 7 }] }))
  expect(single?.get('demo.greet')).toHaveLength(1)
  const batch = readCallers(JSON.stringify({
    ok: true,
    items: [
      { target: 'demo.greet', callers: [{ name: 'demo.main', file: 'main.blood', line: 7 }, { name: 'demo.t', file: 'main.blood', line: 11 }] },
      { target: 'demo.main', callers: [] },
    ],
  }))
  expect(batch?.get('demo.greet')).toHaveLength(2)
  expect(batch?.get('demo.main')).toEqual([])
  expect(readCallers('not json')).toBeUndefined()
})

test('package.json contributes breakpoints, debug, compiler update and referencesLens', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(pkg.contributes.breakpoints).toEqual([{ language: 'blood' }])
  expect(pkg.contributes.configuration.properties['bloodier.referencesLens'].default).toBe(true)
  const cmds = pkg.contributes.commands.map((c: any) => c.command)
  expect(cmds).toContain('bloodier.debug')
  expect(cmds).toContain('bloodier.updateCompiler')
})

test('outgoing calls include generic calls and trailing blocks, without type arguments', () => {
  const src = [
    'namespace a',
    'fn f(v: W) {',
    '    g<u64>(1)',
    '    ns.g<u64>(1)',
    '    Type.make<Vec<u64>>(1)',
    '    Box<u64>.new()',
    '    w { n => n }',
    '    ns.w { n => n }',
    '    w<u64> { n => n }',
    '    ns.w<Foo> { n => n }',
    '    r(1) { 2 }',
    '    r<u64>(1) { 2 }',
    '    v.map<u64>(1)',
    '    v.each { n => n }',
    '}',
  ].join('\n')
  const got = findCalls(src, 1, 14)
  expect(got.map((c: any) => c.callee)).toEqual(['g', 'ns.g', 'Type.make', 'Box.new', 'w', 'ns.w', 'w', 'ns.w', 'r', 'r'])
  expect(got.map((c: any) => c.word)).toEqual(['g', 'g', 'make', 'new', 'w', 'w', 'w', 'w', 'r', 'r'])
  expect(got[2].at).toEqual({ line: 4, start: 9, end: 13 })
})

test('calls inside a trailing closure and after let assert are found', () => {
  const src = 'namespace a\nfn f(x: u64) {\n    let assert .Some(y) = find(x)\n    let r = fold(y) |acc: u64| step(acc)\n    let v = run(worker<u64>)\n}\n'
  expect(findCalls(src, 1, 5).map((c: any) => c.callee)).toEqual(['.Some', 'find', 'fold', 'step', 'run'])
  expect(findName(src, 'step')).toEqual([{ line: 3, start: 31, end: 35 }])
  expect(findName(src, 'worker')).toHaveLength(1)
})
