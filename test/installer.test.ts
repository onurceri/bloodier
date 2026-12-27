import { expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { capture, findCompiler } from '../src/compiler'
import { compareVersions, installFromArchive, parseChecksums, parseRelease, parseVersion, platformAsset, sha256File } from '../src/installer'
import { readCallers, readNames } from '../src/names'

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
