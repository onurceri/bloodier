import { beforeAll, expect, test } from 'bun:test'
// @ts-ignore plain JavaScript module
import { init, findTests } from '../src/formatter.mjs'
import { functionAt, location, readListing, readReport } from '../src/report'
// @ts-ignore plain JavaScript module
import { findSymbols } from '../src/symbols.mjs'

beforeAll(() => init('dist/web-tree-sitter.wasm', 'dist/tree-sitter-blood.wasm'))

test('tests are found by namespace, name and lines, also next to a syntax error', () => {
  const src = 'namespace a.b\n\ntest "one" {\n    assert true\n}\n\ntest "says \\"hi\\"" (seed: u64) {\n}\n\nfn broken( {\n'
  expect(findTests(src)).toEqual([{ id: 'a.b.one', name: 'one', line: 2, endLine: 4, random: false }, { id: 'a.b.says "hi"', name: 'says "hi"', line: 6, endLine: 7, random: true }])
})
test('each namespace covers the tests after it', () => {
  const src = 'namespace a;\ntest "x" {}\nnamespace a.b;\ntest "x" {}\nnamespace a;\ntest "y" {}\n'
  expect(findTests(src).map((t: any) => t.id)).toEqual(['a.x', 'a.b.x', 'a.y'])
})
test('a test inside a string is not a test', () => expect(findTests('namespace a\nconst S: str = """\ntest "x" {\n"""\n')).toEqual([]))

const choice = (name: string, observation: object | null, refusal = '') => ({ name, refusal, observation })
test('a report gives each test its result', () => {
  const r = readReport(JSON.stringify({
    choices: [
      choice('a.ok', { stop: 'Complete', stdout: 'hi', stderr: '' }),
      choice('a.bad', { stop: 'Failed', detail: 'blood failure: assert failed in a:a.bad#1 (src/x.blood:11)\n4 != 5\n', engine: 'native', original: '', reduced: '' }),
      choice('a.random', { stop: 'Failed', detail: 'assertion_failed: 535 >= 500', engine: 'vm', original: 't_535', reduced: 't_500', frames: [{ locals: [{ name: 'n', value: '535' }] }] }),
      choice('a.types', null, '[check] rejected type_mismatch\n --> x.blood:4:18'),
    ],
    refusals: [{ name: 'a.types', why: 'same as above' }, { name: 'a.gone', why: 'unknown test target' }],
  }))!
  expect(r.problems).toEqual([])
  expect(r.results.map(x => [x.name, x.outcome])).toEqual([['a.ok', 'passed'], ['a.bad', 'failed'], ['a.random', 'failed'], ['a.types', 'errored'], ['a.gone', 'errored']])
  expect(r.results[0].output).toBe('hi')
  expect(r.results[1]).toMatchObject({ at: { path: 'src/x.blood', line: 11 }, replay: undefined })
  expect(r.results[1].message).toBe('4 != 5\n\nassert failed at src/x.blood:11')
  expect(r.results[2]).toMatchObject({ replay: 't_500', engine: 'vm' })
  expect(r.results[2].message).toContain('n = 535')
  expect(r.results[3].at).toEqual({ path: 'x.blood', line: 4 })
})
test('a file that does not load is a problem for the whole run', () => {
  expect(readReport(JSON.stringify({ choices: [], refusals: [{ name: 'request', why: 'unterminated string' }] }))).toEqual({ results: [], problems: ['unterminated string'] })
  expect(readReport('usage: blood')).toBeUndefined()
})
test('a list gives the names, and says why when there may be more', () => {
  const list = (choices: string[], refusals: object[]) => readListing(JSON.stringify({ choices: choices.map(name => ({ name })), refusals }))
  expect(list(['a.x', 'a.y'], [{ name: 'a.y', why: '[check] rejected type_mismatch' }])).toEqual({ names: ['a.x', 'a.y'], problems: [] })
  expect(list([], [{ name: 'a.f', why: 'no matching tests' }])).toEqual({ names: [], problems: [] })
  expect(list(['a.x'], [{ name: 'a.f', why: 'incomplete reach: [check] ..' }])).toEqual({ names: ['a.x'], problems: ['incomplete reach: [check] ..'] })
  expect(list([], [{ name: 'request', why: '[load] rejected syntax_error' }])?.problems).toEqual(['[load] rejected syntax_error'])
  expect(readListing('error: no')).toBeUndefined()
})
test('the function at the cursor', () => {
  const symbols = findSymbols('namespace a\n\nfn f() {\n}\n\nfn T.g(t: T) {}\nstruct T { x: u64 }\ntest "t" {\n}\nimpl S for T {\n    fn h(t: T) {}\n}\n')
  expect([0, 2, 3, 4, 5, 6, 7, 10].map(line => functionAt<any>(symbols, line)?.name)).toEqual([undefined, 'a.f', 'a.f', undefined, 'a.T.g', undefined, undefined, undefined])
})
test('locations', () => expect(location('nothing here')).toBeUndefined())
