import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findCompiler, otherCompiler, outermostRoot, pinRoot, projectRoot, splitArguments } from '../src/compiler'

function inTemp(run: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-'))
  try { run(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const exe = (path: string) => { writeFileSync(path, ''); chmodSync(path, 0o755); return path }

test('the compiler comes from the setting, then PATH, then ~/.blood/bin', () => inTemp(dir => {
  mkdirSync(join(dir, 'p')); mkdirSync(join(dir, '.blood/bin'), { recursive: true })
  expect(findCompiler('', join(dir, 'p'), dir)).toBeUndefined()
  const home = exe(join(dir, '.blood/bin/blood'))
  expect(findCompiler('', join(dir, 'p'), dir)).toBe(home)
  const path = exe(join(dir, 'p/blood'))
  expect(findCompiler('', join(dir, 'p'), dir)).toBe(path)
  expect(findCompiler(home, join(dir, 'p'), dir)).toBe(home)
  expect(findCompiler(join(dir, 'missing'), join(dir, 'p'), dir)).toBeUndefined()
}))

test('on Windows the compiler is also found where the installers put it', () => inTemp(dir => {
  const find = (path = '', localAppData = join(dir, 'local')) => findCompiler('', path, dir, localAppData, 'win32')
  for (const d of ['a', 'b', 'local/Programs/Blood/bin', '.blood/bin', '.blood/default']) mkdirSync(join(dir, d), { recursive: true })
  expect(find()).toBeUndefined()
  const official = exe(join(dir, 'local/Programs/Blood/bin/blood.exe'))
  expect(find()).toBe(official)
  const bin = exe(join(dir, '.blood/bin/blood.exe'))
  expect(find()).toBe(bin)
  const installed = exe(join(dir, '.blood/default/blood.exe'))
  expect(find()).toBe(installed)
  const onPath = exe(join(dir, 'b/blood.exe'))
  expect(find(`${join(dir, 'a')};${join(dir, 'b')}`)).toBe(onPath)
  // Elsewhere the default folder is reached through bin.
  expect(findCompiler('', '', dir, undefined, 'linux')).toBeUndefined()
}))

test('an installed compiler that another one hides is told apart, with the reason', () => inTemp(dir => {
  mkdirSync(join(dir, 'new')); mkdirSync(join(dir, 'old')); mkdirSync(join(dir, 'link'))
  const installed = exe(join(dir, 'new/blood')), old = exe(join(dir, 'old/blood'))
  symlinkSync(installed, join(dir, 'link/blood'))
  expect(otherCompiler(installed, installed, '', '')).toBeUndefined()
  expect(otherCompiler(installed, join(dir, 'link/blood'), '', join(dir, 'link'))).toBeUndefined()
  expect(otherCompiler(installed, old, old, '')).toBe(`the bloodier.compilerPath setting points to ${old}`)
  expect(otherCompiler(installed, undefined, '/missing', '')).toBe('the bloodier.compilerPath setting points to /missing')
  expect(otherCompiler(installed, old, '', join(dir, 'old'))).toBe(`${old} comes first on your PATH`)
  expect(otherCompiler(installed, old, '', '')).toBe(`${old} is found first`)
  expect(otherCompiler(installed, undefined, '', '')).toBe('no runnable compiler was found')
}))

test('the project root is the nearest manifest inside the workspace folder', () => inTemp(dir => {
  mkdirSync(join(dir, 'app/src'), { recursive: true })
  expect(projectRoot(join(dir, 'app/src/a.blood'), dir)).toBeUndefined()
  writeFileSync(join(dir, 'app/package.blood'), '')
  expect(projectRoot(join(dir, 'app/src/a.blood'), dir)).toBe(join(dir, 'app'))
  expect(outermostRoot(join(dir, 'app'), dir)).toBe(join(dir, 'app'))
  expect(pinRoot(join(dir, 'app'), dir)).toBe(join(dir, 'app'))
  writeFileSync(join(dir, 'workspace.blood'), '')
  expect(outermostRoot(join(dir, 'app'), dir)).toBe(dir)
  expect(pinRoot(join(dir, 'app'), dir)).toBe(dir)
  expect(pinRoot(join(dir, 'app'), join(dir, 'app'))).toBe(join(dir, 'app'))
}))

test('typed arguments split like in a shell', () => {
  expect(splitArguments('  check   --json ')).toEqual(['check', '--json'])
  expect(splitArguments(`a "b c" 'd "e"' f"g h"i ""`)).toEqual(['a', 'b c', 'd "e"', 'fg hi', ''])
  expect(splitArguments(String.raw`a\ b "c\"d" 'e\f' "g\h"`)).toEqual(['a b', 'c"d', String.raw`e\f`, String.raw`g\h`])
  expect(splitArguments('')).toEqual([])
  expect(splitArguments('a "b')).toBeUndefined()
})
