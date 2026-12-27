import { createHash } from 'node:crypto'
import { join } from 'node:path'

/** Where the debug build goes: a folder for each project, used again by its later builds. */
export function debugBinary(tmp: string, root: string, name = 'blood-app', platform = process.platform): string {
  const file = name.replace(/[^A-Za-z0-9._-]/g, '_')
  return join(tmp, 'bloodier-debug', createHash('sha256').update(root).digest('hex').slice(0, 12), platform === 'win32' ? `${file}.exe` : file)
}

export const debugArguments = (name: string | undefined, out: string) => ['--json', 'build', ...(name ? [name] : []), '--dev', '--symbols', '-o', out]

/** Why `blood --json build` failed, from what it printed; undefined only when it says it succeeded. */
export function buildFailure(out: string, err: string): { line: string; full: string } | undefined {
  let json: any
  try { json = JSON.parse(out) } catch { /* reported as it is */ }
  if (json?.ok === true) return
  // The reason is in `message`, in the compiler's `diagnostics`, or, for a usage error, in `error` itself.
  const diagnostics: string[] = Array.isArray(json?.diagnostics) ? json.diagnostics.map(String) : []
  const full = String(json?.message ?? (diagnostics.join('\n\n') || json?.error || `${err}\n${out}`)).trim()
  const line = full.split('\n').find(l => l.trim() && !l.startsWith('warning:'))?.trim()
  return { line: line ?? 'blood printed no reason', full: full || 'blood printed no reason' }
}

/** The CodeLLDB session. `summaries` teaches LLDB to show Blood values. */
export const launchConfig = (name: string | undefined, program: string, cwd: string, summaries: string) => ({
  type: 'lldb',
  request: 'launch',
  name: name ? `Debug ${name}` : 'Debug Blood',
  program,
  args: [],
  cwd,
  initCommands: [`command script import "${summaries}"`],
})
