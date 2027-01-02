import { expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readRefusal, Toolchains, type Refusal } from '../src/toolchains'

const OLD = 'blood: ../workspace.blood pins Blood 0.0.26, which is older than the minimum allowed checkout pin 0.0.30; raise the pin, or set BLOOD_TOOLCHAIN=0.0.26 (or BLOOD_TOOLCHAIN=local) if you trust this checkout\n'
const MISSING = 'blood: toolchain 0.0.77 is not installed; run `blood toolchain install 0.0.77` (or set BLOOD_TOOLCHAIN=local)\n'

test('a refusal names the version and the reason', () => {
  expect(readRefusal(OLD)).toEqual({ version: '0.0.26', reason: OLD.slice(7, -1) })
  expect(readRefusal('warning: something\n' + MISSING)).toEqual({ version: '0.0.77', reason: MISSING.slice(7, -1) })
  // `blood lsp` starts anyway, and 0.0.19 downloads the version itself.
  expect(readRefusal('blood: ./workspace.blood pins Blood 0.0.26; running 0.0.30 instead')).toBeUndefined()
  expect(readRefusal('blood: toolchain 0.0.30 pinned by ./workspace.blood; auto-installing (set BLOOD_TOOLCHAIN_AUTO=0 to skip)')).toBeUndefined()
  expect(readRefusal('error: boom')).toBeUndefined()
  expect(readRefusal('')).toBeUndefined()
})

// A stand-in for blood: the project's `pin` file is what it refuses, and it has the versions in `installed`.
async function inProject(run: (at: { dir: string; write: (name: string, text: string) => void; starts: () => number; told: Refusal[]; choices: Record<string, string>; toolchains: Toolchains }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-'))
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text)
  try {
    write('log', ''); write('pin', ''); write('installed', '')
    write('blood', `#!/bin/sh
echo "$*" >> log
if [ -n "$BLOOD_TOOLCHAIN" ]; then
  grep -qx "$BLOOD_TOOLCHAIN" installed && exit 0
  echo "blood: toolchain $BLOOD_TOOLCHAIN is not installed; run it" >&2; exit 2
fi
pin=$(cat pin)
[ -z "$pin" ] && exit 0
echo "blood: ./workspace.blood pins Blood $pin, which is older than the minimum" >&2; exit 2
`)
    chmodSync(join(dir, 'blood'), 0o755)
    const told: Refusal[] = [], choices: Record<string, string> = {}
    const toolchains = new Toolchains({ compiler: () => join(dir, 'blood'), chosen: root => choices[root], refused: (_, r) => told.push(r) })
    await run({ dir, write, starts: () => readFileSync(join(dir, 'log'), 'utf8').split('\n').length - 1, told, choices, toolchains })
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('a project without a refused pin runs as before, and is asked once', () => inProject(async ({ dir, starts, told, toolchains }) => {
  expect(await Promise.all([toolchains.env(dir), toolchains.env(dir)])).toEqual([undefined, undefined])
  expect(starts()).toBe(1)
  expect(told).toEqual([])
}))

test('a refused pin is reported, and runs only after the user chose it', () => inProject(async ({ dir, write, told, choices, toolchains }) => {
  write('pin', '0.0.26'); write('installed', '0.0.26\n')
  expect(await toolchains.env(dir)).toBeUndefined()
  expect(told).toEqual([{ version: '0.0.26', installed: true, reason: expect.stringContaining('pins Blood 0.0.26') }])
  choices[dir] = '0.0.26'
  toolchains.clear()
  expect(await toolchains.env(dir)).toEqual({ BLOOD_TOOLCHAIN: '0.0.26' })
  expect(told.length).toBe(1)
}))

test('a choice does not outlive the pin it was made for', () => inProject(async ({ dir, write, told, choices, toolchains }) => {
  write('pin', '0.0.26'); write('installed', '0.0.25\n0.0.26\n')
  choices[dir] = '0.0.26'
  expect(await toolchains.env(dir)).toEqual({ BLOOD_TOOLCHAIN: '0.0.26' })
  expect(await toolchains.recheck()).toBe(false)
  write('pin', '0.0.25')
  expect(await toolchains.recheck()).toBe(true)
  expect(await toolchains.env(dir)).toBeUndefined()
  expect(told.map(r => r.version)).toEqual(['0.0.25'])
  write('pin', '')
  expect(await toolchains.recheck()).toBe(true)
  expect(await toolchains.env(dir)).toBeUndefined()
}))

test('a version that is not installed is not run, even when chosen', () => inProject(async ({ dir, write, told, choices, toolchains }) => {
  write('pin', '0.0.26')
  choices[dir] = '0.0.26'
  expect(await toolchains.env(dir)).toBeUndefined()
  expect(told).toEqual([{ version: '0.0.26', installed: false, reason: expect.stringContaining('not installed') }])
}))
