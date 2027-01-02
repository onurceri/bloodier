import { beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
// @ts-ignore plain JavaScript module
import { init, format } from '../src/formatter.mjs'

beforeAll(() => init('dist/web-tree-sitter.wasm', 'dist/tree-sitter-blood.wasm'))
const body = (s: string) => `fn f() {\n${s}\n}\n`

describe('Blood 0.0.27 to 0.0.30', () => {
  test('default values in service operations, and @sealed', () => {
    expect(format('pub service S {\n    fn  go(x:u64=1, o: Option<u64> = .None)->u64 fails { E }\n}\n\n@sealed\npub struct T { a:u64 }\n'))
      .toBe('pub service S {\n    fn go(x: u64 = 1, o: Option<u64> = .None) -> u64 fails { E }\n}\n\n@sealed\npub struct T { a: u64 }\n')
  })
  test('tagged strings stay one literal', () => {
    expect(format(body('let q=sql"a ${ x }"\nlet r = a.b.sql"y"\nlet s = sql "z"'))).toBe(body('    let q = sql"a ${ x }"\n    let r = a.b.sql"y"\n    let s = sql "z"'))
  })
  test('a tagged string inside another one', () => {
    expect(format(body('let n=html"<div>${html"<em>${"a<b"}</em>"}</div>"'))).toBe(body('    let n = html"<div>${html"<em>${"a<b"}</em>"}</div>"'))
  })
  test('${ in a test name is text', () => {
    expect(format('test "wraps in ${...} and $x" { a( 1 ) }')).toBe('test "wraps in ${...} and $x" { a(1) }\n')
  })
  test('tagged strings in match arms', () => {
    const text = body('    let q = match f {\n        .All => sql"SELECT a, b",\n        .One => sql"SELECT c",\n    }')
    expect(format(text)).toBe(text)
  })
})

describe('layout', () => {
  test('spacing, signatures and one-line blocks', () => {
    expect(format('pub fn   add( a:u64,b : u64 )->u64{ a+b }')).toBe('pub fn add(a: u64, b: u64) -> u64 { a + b }\n')
  })
  test('a long signature gets one parameter per line', () => {
    expect(format('fn long(first_argument: std.bytes.Bytes, second_argument: Vec<std.bytes.Bytes>, third_argument: u64) -> u64 { 1 }'))
      .toBe('fn long(\n    first_argument: std.bytes.Bytes,\n    second_argument: Vec<std.bytes.Bytes>,\n    third_argument: u64,\n) -> u64 { 1 }\n')
  })
  test('a long signature breaks its parameters before needs and fails', () => {
    const want = 'fn load(\n    path: std.path.Path,\n    limit: u64,\n    order: SortOrder,\n) -> Vec<User> needs { std.sys.Fs } fails { std.sys.IoError } {\n    1\n}\n'
    expect(format('fn load(path: std.path.Path, limit: u64, order: SortOrder) -> Vec<User> needs { std.sys.Fs } fails {\n    std.sys.IoError\n} {\n    1\n}')).toBe(want)
    expect(format(want)).toBe(want)
  })
  test('needs and fails get their own lines when they do not fit after the parameters', () => {
    const want = 'fn open(user: u64) -> Session\n    needs { sql.Db, std.sys.Clock, std.sys.Random }\n    fails { bloody.Unavailable, sql.Error }\n{\n    1\n}\n'
    expect(format('fn open(user: u64) -> Session needs { sql.Db, std.sys.Clock, std.sys.Random } fails { bloody.Unavailable, sql.Error } {\n1\n}')).toBe(want)
    expect(format(want)).toBe(want)
    expect(format('fn f() -> u64\n    needs { A }\n    fails { B }\n{\n    1\n}')).toBe('fn f() -> u64 needs { A } fails { B } {\n    1\n}\n')
  })
  test('a long provide list gets one layer per line and keeps each layer whole', () => {
    expect(format('test "t" {\n    provide { sql.sqlite.MemoryWith(.{ migrations: migrations() }), std.sys.Clock.Test, std.sys.Random.Live, Out } {\n        a()\n    }\n}'))
      .toBe('test "t" {\n    provide {\n        sql.sqlite.MemoryWith(.{ migrations: migrations() }),\n        std.sys.Clock.Test,\n        std.sys.Random.Live,\n        Out,\n    } {\n        a()\n    }\n}\n')
  })
  test('a while condition that breaks also breaks the body', () => {
    expect(format(body('while first_condition_is_quite_long(a) && second_condition_is_quite_long(b) && third_condition(c) { i += 1 }')))
      .toBe(body('    while first_condition_is_quite_long(a)\n        && second_condition_is_quite_long(b)\n        && third_condition(c) {\n        i += 1\n    }'))
  })
  test('a long comparison breaks before the operator, not inside a small call', () => {
    const long = '"' + 'x'.repeat(80) + '"'
    const want = body(`    assert text(made)\n        == ${long}`)
    expect(format(body(`assert text(made) == ${long}`))).toBe(want)
    expect(format(want)).toBe(want)
    expect(format(body('assert numbers(made) == [1000000, 2000000, 3000000, 4000000, 5000000, 6000000, 7000000, 8000000, 90000]'))).toContain('numbers(made) == [\n')
  })
  test('a clause that was split goes back on one line when it fits', () => {
    expect(format('fn f() fails {\n    A,\n    B,\n} { 1 }')).toBe('fn f() fails { A, B } { 1 }\n')
  })
  test('trailing blocks stay attached and chains are indented', () => {
    expect(format(body('let r = xs\n.filter { x => x > 1 }\n.map { x =>\nx*2\n}')))
      .toBe(body('    let r = xs\n        .filter { x => x > 1 }\n        .map { x =>\n            x * 2\n        }'))
  })
  test('line-end semicolons go, one-line ones stay', () => {
    expect(format(body('a();\nif x { b(); c() }'))).toBe(body('    a()\n    if x { b(); c() }'))
  })
  test('comments are kept', () => {
    expect(format(body('// one\nlet x = 1   // two\n/// three\nlet y = 2'))).toBe(body('    // one\n    let x = 1 // two\n    /// three\n    let y = 2'))
  })
})

describe('Blood 0.0.26 syntax', () => {
  const formats = (input: string, want: string) => {
    expect(format(body(input))).toBe(body(want))
    expect(format(body(want))).toBe(body(want))
  }
  test('let assert', () => {
    formats('let   assert .Some(x)=f();', '    let assert .Some(x) = f()')
    formats('let assert .Ok(v): Result<u64, str> = f()', '    let assert .Ok(v): Result<u64, str> = f()')
    formats('let assert = 1', '    let assert = 1')
  })
  test('a typed closure after a call', () => {
    formats('let r = fold(a)|x:u64|x+1', '    let r = fold(a) |x: u64| x + 1')
    formats('let r = fold<u64>(a) |x: u64,y| -> u64 { x+y }', '    let r = fold<u64>(a) |x: u64, y| -> u64 { x + y }')
    formats('let r = fold(a) |acc: u64| {\nlet y = acc\ny + 1\n}', '    let r = fold(a) |acc: u64| {\n        let y = acc\n        y + 1\n    }')
  })
  test('a closure on its own line stays its own statement', () => {
    formats('setup();\n|x: u64| x + 1', '    setup();\n    |x: u64| x + 1')
    formats('setup()\n|x: u64| x + 1', '    setup()\n    |x: u64| x + 1')
  })
  test('type arguments on a value', () => {
    formats('let x = Option.None<u64>;\nlet v = f(worker<u64>,2)', '    let x = Option.None<u64>\n    let v = f(worker<u64>, 2)')
    formats('let v = [worker<u64>, worker<Vec<u64>>]', '    let v = [worker<u64>, worker<Vec<u64>>]')
  })
})

describe('meaning', () => {
  test('a tagged string keeps its tag attached', () => {
    expect(format(body('let q = sql"SELECT $x"'))).toContain('sql"SELECT $x"')
  })
  test('a line-leading -x is its own expression, - x continues the line above', () => {
    expect(format(body('let k = a + 1\n-k * 2'))).toBe(body('    let k = a + 1\n    -k * 2'))
    expect(format(body('let k = a + 1\n    - b'))).toContain('\n        - b')
  })
  test('multi-line strings are untouched', () => {
    const s = 'const A: str = """\n   keep   this\n  """\n'
    expect(format(s)).toBe(s)
  })
  test('a one-tuple keeps its comma and parentheses do not gain one', () => {
    expect(format(body('let a = (x,)\nlet b = (x)'))).toBe(body('    let a = (x,)\n    let b = (x)'))
  })
})

test('source with a syntax error is refused', () => expect(format('fn f( {')).toBeNull())
test('CRLF files stay CRLF', () => expect(format('fn f() {\r\na()\r\n}\r\n')).toBe('fn f() {\r\n    a()\r\n}\r\n'))
test('empty and comment-only files', () => {
  expect(format('// only a note\n')).toBe('// only a note\n')
  expect(format('')).toBe('')
})
test('formatting twice changes nothing', () => {
  const once = format(readFileSync('test/messy.blood', 'utf8'))
  expect(once).not.toBeNull()
  expect(format(once)).toBe(once)
})
