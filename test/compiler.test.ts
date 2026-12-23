import { expect, test } from 'bun:test'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findCompiler, projectRoot } from '../src/compiler'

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

test('the project root is the nearest manifest inside the workspace folder', () => inTemp(dir => {
  mkdirSync(join(dir, 'app/src'), { recursive: true })
  expect(projectRoot(join(dir, 'app/src/a.blood'), dir)).toBeUndefined()
  writeFileSync(join(dir, 'app/package.blood'), '')
  expect(projectRoot(join(dir, 'app/src/a.blood'), dir)).toBe(join(dir, 'app'))
}))
