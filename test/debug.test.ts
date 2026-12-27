import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFailure, debugArguments, debugBinary, launchConfig } from '../src/debug'

test('each project has its own debug folder, the same every time', () => {
  const a = debugBinary('/t', '/work/a', 'demo.main', 'linux')
  expect(a).toBe(debugBinary('/t', '/work/a', 'demo.main', 'linux'))
  expect(a).toMatch(/^\/t\/bloodier-debug\/[0-9a-f]{12}\/demo\.main$/)
  expect(debugBinary('/t', '/work/b', 'demo.main', 'linux')).not.toBe(a)
  expect(debugBinary('/t', '/work/a', undefined, 'win32')).toEndWith('/blood-app.exe')
  expect(debugBinary('/t', '/work/a', 'a/b c', 'linux')).toEndWith('/a_b_c')
  expect(debugArguments('demo.main', a)).toEqual(['--json', 'build', 'demo.main', '--dev', '--symbols', '-o', a])
  expect(debugArguments(undefined, a)).toEqual(['--json', 'build', '--dev', '--symbols', '-o', a])
})

test('a debug build succeeded only when the compiler says so, and else its reason is shown', () => {
  const line = (json: object) => buildFailure(JSON.stringify(json), '')?.line
  expect(buildFailure('{"ok":true,"stage":"check","diagnostics":[]}', 'a warning')).toBeUndefined()
  expect(line({ ok: false, error: 'package.blood has no `entry:` field; pass an entry' })).toBe('package.blood has no `entry:` field; pass an entry')
  expect(line({ ok: false, error: 'host_refused', message: 'native link failed\nerrno 13' })).toBe('native link failed')
  const typed = buildFailure(JSON.stringify({ ok: false, stage: 'check', diagnostics: ['[check] rejected type_mismatch: x at main.blood:2:30\n --> main.blood:2:30', '[check] rejected other'] }), '')!
  expect(typed.line).toBe('[check] rejected type_mismatch: x at main.blood:2:30')
  expect(typed.full).toContain(' --> main.blood:2:30')
  expect(typed.full).toContain('rejected other')
  expect(buildFailure('', 'warning: ignoring .blood\nerror: boom\n')!.line).toBe('error: boom')
  expect(buildFailure('', '')!.line).toBe('blood printed no reason')
  expect(buildFailure('{}', '')).toBeDefined()
})

test('the debug session loads the str summary', () => {
  expect(launchConfig('demo.main', '/o', '/p', '/x y/blood_str.py')).toMatchObject({ type: 'lldb', program: '/o', cwd: '/p', initCommands: ['command script import "/x y/blood_str.py"'] })
})

// The summary runs in LLDB's Python; here `lldb` and the process are stand-ins.
test('the str summary reads each form of a str, and nothing else', () => {
  const script = String.raw`
import struct, sys, types
class Error:
    failed = False
    def Fail(self): return self.failed
sys.modules['lldb'] = types.SimpleNamespace(SBError=Error)
sys.path.insert(0, sys.argv[1])
from blood_str import summary

memory = {}
class Process:
    def ReadMemory(self, at, n, error):
        if at not in memory: error.failed = True; return None
        return memory[at][:n]
class Value:
    def __init__(self, raw): self.raw = raw
    def GetData(self): return types.SimpleNamespace(ReadRawData=lambda error, at, n: self.raw)
    def GetProcess(self): return Process()
def show(raw): print(summary(Value(raw), {}))
def inline(b): show(b.ljust(23, b'\0') + bytes([0x80 + len(b)]))
def outline(at, b, cap, length=None):
    memory[at] = b
    show(struct.pack('<QQQ', at, len(b) if length is None else length, cap))

inline(b'')
inline(bytes.fromhex('c3a9e29c9320f09f9880'))
inline(b'a\0"\n')
inline(b'abcdefghijklmnopqrstuvw')
outline(0x1000, b'a literal', 0)
outline(0x2000, b'', 0)
outline(0x3000, b'on the heap, long enough to be there', 64)
outline(0x4000, b'a slice', 0xb0 << 56)
outline(0x5000, b'x' * 1023 + bytes.fromhex('c3a9'), 0)
outline(0x6000, struct.pack('<QQ', 0x104c04, 1) + b'freed by now, garbage', 64)
outline(0x7000, b'\xff\xfe', 0)
outline(0x8000, b'longer than it can hold', 8)
show(bytes(24))
show(struct.pack('<QQQ', 0xdead0000, 5, 0))
show(bytes([0xAA]) * 24)
show(bytes(23) + b'\x99')
show(None)
`
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-'))
  try {
    writeFileSync(join(dir, 'run.py'), script)
    const r = spawnSync('python3', ['-B', join(dir, 'run.py'), join(process.cwd(), 'src')], { encoding: 'utf8' })
    expect(r.stderr).toBe('')
    expect(r.stdout.split('\n').slice(0, -1)).toEqual([
      '""', '"é✓ 😀"', String.raw`"a\u0000\"\n"`, '"abcdefghijklmnopqrstuvw"', '"a literal"', '""', '"on the heap, long enough to be there"', '"a slice"',
      `"${'x'.repeat(1023)}"…`, ...Array(8).fill('<not available>'),
    ])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the command line goes on after a file it cannot read or write, and exits 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-'))
  const file = (name: string, text: string) => { writeFileSync(join(dir, name), text); return join(dir, name) }
  const ugly = 'namespace a\nfn f( ) {}\n'
  const run = (...args: string[]) => spawnSync('node', ['dist/cli.mjs', ...args], { encoding: 'utf8' })
  try {
    const bad = file('bad.blood', ugly), locked = file('locked.blood', ugly), missing = join(dir, 'missing.blood')
    chmodSync(locked, 0)
    for (const files of [[missing, dir, locked, bad], [bad, missing, dir, locked]]) {
      const r = run('--check', ...files)
      expect(r.status).toBe(2)
      expect(r.stdout).toBe(`not formatted: ${bad}\n`)
      const lines = r.stderr.trim().split('\n')
      expect(lines.length).toBe(3)
      for (const [i, f] of [missing, dir, locked].entries()) expect(lines[i]).toStartWith(`${f}: `)
    }
    chmodSync(locked, 0o444)
    for (const files of [[locked, bad], [bad, locked]]) {
      writeFileSync(bad, ugly)
      const r = run('--write', ...files)
      expect(r.status).toBe(2)
      expect(r.stdout).toBe(`formatted ${bad}\n`)
      expect(r.stderr.trim().split('\n')).toEqual([expect.stringContaining(`${locked}: `)])
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
