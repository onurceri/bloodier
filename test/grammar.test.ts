import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const tm = require('vscode-textmate'), onig = require('vscode-oniguruma')

await onig.loadWASM(readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm')).buffer)
const registry = new tm.Registry({
  onigLib: Promise.resolve({ createOnigScanner: (s: string[]) => new onig.OnigScanner(s), createOnigString: (s: string) => new onig.OnigString(s) }),
  loadGrammar: async () => tm.parseRawGrammar(readFileSync('syntaxes/blood.tmLanguage.json', 'utf8'), 'blood.json'),
})
const grammar = await registry.loadGrammar('source.blood')
/** The innermost scope of each piece of text on the line, without `.blood`. */
function scopes(line: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const t of grammar.tokenizeLine(line, tm.INITIAL).tokens) out[line.slice(t.startIndex, t.endIndex).trim()] = t.scopes.at(-1).replace(/\.blood$/, '')
  return out
}
const FN = 'entity.name.function', TYPE = 'entity.name.type', VARIANT = 'variable.other.enummember', CONST = 'variable.other.constant'

test('function names, generic or not', () => {
  expect(scopes('pub fn path_text(call: Call) -> str {')).toMatchObject({ path_text: FN, Call: TYPE })
  expect(scopes('pub fn body_of<T: std.Json>(call: Call) -> T {')).toMatchObject({ body_of: FN, fn: 'storage.type', Json: TYPE, T: TYPE })
  expect(scopes('pub fn FmtTemplate.generate(t: u64) {')).toMatchObject({ FmtTemplate: TYPE, generate: FN })
  expect(scopes('std.json.decode_bytes<T>(x)')).toMatchObject({ decode_bytes: FN })
  expect(scopes('let m = make<Map<str, Vec<u64>>>(x)')).toMatchObject({ make: FN })
})
test('a comparison is not a generic call', () => {
  expect(Object.values(scopes('if count < b && c > (d) {'))).not.toContain(FN)
})
test('fn types are not declarations', () => expect(scopes('f: fn(u64) -> u64,')).toMatchObject({ fn: 'storage.type' }))
test('types behind packages, variants and constants', () => {
  expect(scopes('fails { http.Answered }')).toMatchObject({ Answered: TYPE })
  expect(scopes('std.json.Bad { at, .. } => 1')).toMatchObject({ Bad: TYPE })
  expect(scopes('http.Response.status(500)')).toMatchObject({ Response: TYPE, status: FN })
  expect(scopes('let .Some(req) = x')).toMatchObject({ Some: VARIANT })
  expect(scopes('Option.None')).toMatchObject({ Option: TYPE, None: VARIANT })
  expect(scopes('if n > MAX_ID {')).toMatchObject({ MAX_ID: CONST })
  expect(scopes('std.u64.MAX')).toMatchObject({ MAX: CONST })
})
