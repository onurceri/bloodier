import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { capture, findCompiler } from '../src/compiler'
import { compareVersions, installFromArchive, parseChecksums, parseRelease, parseVersion, platformAsset, sha256File } from '../src/installer'
import { postfixItems, readCallers, readNames } from '../src/names'
// @ts-ignore plain JavaScript module
import { init } from '../src/formatter.mjs'
// @ts-ignore plain JavaScript module
import { postfixTarget } from '../src/symbols.mjs'

test('version parsing, comparison and platform asset mapping', () => {
  expect(parseVersion('v0.0.24')).toBe('0.0.24')
  expect(parseVersion('blood 0.0.24 (store vintage #e480e909)')).toBe('0.0.24')
  expect(parseVersion('no version')).toBeUndefined()
  expect(compareVersions('0.0.19', '0.0.24')).toBe(-1)
  expect(compareVersions('0.0.24', '0.0.24')).toBe(0)
  expect(compareVersions('0.1.0', '0.0.99')).toBe(1)
  expect(platformAsset('0.0.24', 'darwin', 'arm64')).toBe('blood-0.0.24-macos-arm64.tar.gz')
  expect(platformAsset('0.0.24', 'linux', 'x64')).toBe('blood-0.0.24-linux-x86_64.tar.gz')
  expect(platformAsset('0.0.24', 'linux', 'arm64')).toBe('blood-0.0.24-linux-arm64.tar.gz')
  expect(platformAsset('0.0.24', 'win32', 'x64')).toBe('blood-0.0.24-windows-x86_64.zip')
  expect(platformAsset('0.0.24', 'darwin', 'x64')).toBeUndefined()
})

test('checksum parsing is fail-closed on malformed or conflicting entries', () => {
  const h1 = 'e17a873659d8efbc8b772a50fdfda5d4caa34918f03d69b7bbc519028aceda94'
  const h2 = '668b100fa33ad18a6ecd06977bf758c0c24eccdcdf2ea8f813d37d83c7f483d9'
  const map = parseChecksums(`${h1}  blood-0.0.24-linux-x86_64.tar.gz\n${h2} *blood-0.0.24-linux-arm64.tar.gz\n`)
  expect(map.get('blood-0.0.24-linux-x86_64.tar.gz')).toBe(h1)
  expect(map.get('blood-0.0.24-linux-arm64.tar.gz')).toBe(h2)
  expect(() => parseChecksums('not-a-hash  file.tar.gz')).toThrow(/Malformed/)
  expect(() => parseChecksums(`${h1}  a.tar.gz\n${h2}  a.tar.gz`)).toThrow(/Conflicting/)
})

test('parseRelease reads GitHub release metadata', () => {
  const rel = parseRelease({
    tag_name: 'v0.0.24',
    html_url: 'https://github.com/anomalyco/blood/releases/tag/v0.0.24',
    assets: [{ name: 'SHA256SUMS.txt', browser_download_url: 'https://example.com/SHA256SUMS.txt' }],
  })
  expect(rel.version).toBe('0.0.24')
  expect(rel.assets.get('SHA256SUMS.txt')).toBe('https://example.com/SHA256SUMS.txt')
})

test('installFromArchive verifies SHA-256 and installs the ~/.blood symlink layout', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-inst-'))
  try {
    const src = join(dir, 'pkg')
    mkdirSync(src)
    const fakeBin = join(src, 'blood')
    writeFileSync(fakeBin, '#!/bin/sh\necho "blood 0.0.24 (test)"\n')
    chmodSync(fakeBin, 0o755)
    const archive = join(dir, 'blood-0.0.24.tar.gz')
    execFileSync('tar', ['-czf', archive, '-C', src, 'blood'])
    const goodHash = await sha256File(archive)
    const root = join(dir, '.blood')

    await expect(installFromArchive({ version: '0.0.24', archivePath: archive, expectedSha256: '0'.repeat(64), rootDir: root })).rejects.toThrow(/SHA-256 mismatch/)
    expect(existsSync(join(root, 'bin/blood'))).toBe(false)

    const installed = await installFromArchive({ version: '0.0.24', archivePath: archive, expectedSha256: goodHash, rootDir: root })
    expect(installed).toBe(join(root, 'bin/blood'))
    expect(readlinkSync(join(root, 'default'))).toBe('toolchains/v0.0.24')
    expect(execFileSync(installed, ['--version'], { encoding: 'utf8' }).trim()).toBe('blood 0.0.24 (test)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a Windows install is found without symbolic links, and an update is picked up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-inst-'))
  try {
    const root = join(dir, '.blood')
    const install = async (version: string) => {
      const src = join(dir, version)
      mkdirSync(src)
      writeFileSync(join(src, 'blood.exe'), version)
      chmodSync(join(src, 'blood.exe'), 0o755)
      const archive = join(dir, `${version}.zip`)
      execFileSync('zip', ['-q', archive, 'blood.exe'], { cwd: src })
      return installFromArchive({ version, archivePath: archive, expectedSha256: await sha256File(archive), rootDir: root, platform: 'win32' })
    }
    for (const version of ['0.0.24', '0.0.25']) {
      const installed = await install(version)
      expect(installed).toBe(join(root, 'default', 'blood.exe'))
      expect(findCompiler('', '', dir, undefined, 'win32')).toBe(installed)
      expect(readFileSync(installed, 'utf8')).toBe(version)
    }
    expect(existsSync(join(root, 'bin'))).toBe(false)
    // The update moved `default` and left the old toolchain whole.
    expect(existsSync(join(root, 'toolchains/v0.0.24/blood.exe'))).toBe(true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('every postfix template that fits its expression compiles', async () => {
  const blood = findCompiler('', process.env.PATH, homedir())
  if (!blood) return // skipped when blood is not installed
  await init('dist/web-tree-sitter.wasm', 'dist/tree-sitter-blood.wasm')
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-postfix-'))
  try {
    await capture(blood, ['new', 'demo'], dir)
    const proj = join(dir, 'demo')
    const head = 'namespace demo\n\npub struct P { x: u64 }\npub fn h(x: u64) -> u64 fails { std.NotFound } { x }\n'
    // One function per template and expression, so one run of the compiler checks them all.
    const functions: string[] = []
    const add = (expr: string, type: string, labels: string[]) => {
      const src = `namespace demo\nfn f() {\n    ${expr}.\n}\n`
      const t = postfixTarget(src, 2, expr.length + 5)!
      for (const item of postfixItems(t.expr, '', t.standalone, t.kind, t.braced).filter(i => labels.includes(i.label))) {
        const text = item.snippet.replace(/\$\{1:(\w+)\}/g, '$1').replace('$0', '').replace(/\\([\\$}])/g, '$1')
        const body = {
          if: text, while: text, match: text.replace('\n\t\n', '\n\t_ => {}\n'), let: text, return: text, dbg: `let _ = ${text}`, try: `let _ = ${text}`, not: `let _ = ${text}`,
          some: `let _: std.Option<${type}> = ${text}`, ok: `let _: std.Result<${type}, str> = ${text}`, err: `let _: std.Result<u8, ${type}> = ${text}`,
        }[item.label]!
        functions.push(`pub fn f${functions.length}(a: u64, c: bool)${item.label === 'return' ? ` -> ${type}` : ''} {\n${body}\n}\n`)
      }
    }
    const all = ['if', 'while', 'match', 'let', 'return', 'dbg', 'not', 'some', 'ok', 'err']
    for (const expr of ['c', 'true', 'a == 1', 'P { x: 1 }.x == 1', 'match c { _ => c }']) add(expr, 'bool', all)
    add('P { x: 1 }', 'P', ['match', 'let', 'return', 'some', 'ok', 'err'])
    add('h(1)', 'u64', ['try'])
    writeFileSync(join(proj, 'probe.blood'), head + functions.join(''))
    const { out, err } = await capture(blood, ['check'], proj)
    expect((out + err).trim()).toBe('ok: check')
    expect(functions.length).toBe(57)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60_000)

test('live Blood compiler integration: batched show --callers and map --sig', async () => {
  const blood = findCompiler('', process.env.PATH, homedir())
  if (!blood) return // skipped when blood is not installed
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-live-'))
  try {
    await capture(blood, ['new', 'demo'], dir)
    const proj = join(dir, 'demo')
    const [callersOut, mapOut] = await Promise.all([
      capture(blood, ['--json', 'show', '--callers', '--kind', 'all', 'demo.greet', 'demo.main'], proj),
      capture(blood, ['--json', 'map', '--sig'], proj),
    ])
    const callers = readCallers(callersOut.out)
    expect(callers?.get('demo.greet')?.map(c => c.name).sort()).toEqual(['demo.greets', 'demo.main'])
    expect(callers?.get('demo.main')).toEqual([])
    const names = readNames(mapOut.out)
    expect(names?.find(n => n.name === 'demo.greet')?.file).toBe('main.blood')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
