import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

function runnable(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
}

const onPath = (pathVar: string | undefined, platform: NodeJS.Platform) => (pathVar ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean)

/** The `blood` compiler: the setting, else PATH, else where the installers put it. */
export function findCompiler(setting: string, pathVar: string | undefined, home: string, localAppData = process.env.LOCALAPPDATA, platform = process.platform): string | undefined {
  if (setting) return runnable(setting) ? setting : undefined
  const win = platform === 'win32'
  const dirs = [
    ...onPath(pathVar, platform),
    // On Windows Bloodier's own install is `default`, a junction: links to files need extra rights there.
    ...(win ? [join(home, '.blood', 'default')] : []),
    join(home, '.blood', 'bin'),
    ...(win && localAppData ? [join(localAppData, 'Programs', 'Blood', 'bin')] : []),
  ]
  return dirs.map(d => join(d, win ? 'blood.exe' : 'blood')).find(runnable)
}

/** Why `used`, the compiler Bloodier picked, is not the `installed` one; undefined when it is. */
export function otherCompiler(installed: string, used: string | undefined, setting: string, pathVar: string | undefined, platform = process.platform): string | undefined {
  const real = (path: string) => {
    try { path = realpathSync(path) } catch { /* compared as it is */ }
    return platform === 'win32' ? path.toLowerCase() : path
  }
  if (used && real(used) === real(installed)) return
  if (setting) return `the bloodier.compilerPath setting points to ${setting}`
  if (!used) return 'no runnable compiler was found'
  const from = onPath(pathVar, platform).some(d => join(d, platform === 'win32' ? 'blood.exe' : 'blood') === used) ? 'comes first on your PATH' : 'is found first'
  return `${used} ${from}`
}

/** The nearest folder at or above `file` with a Blood manifest, not going above `stop`. */
export function projectRoot(file: string, stop: string): string | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'package.blood')) || existsSync(join(dir, 'workspace.blood'))) return dir
    if (dir === stop || dir === dirname(dir)) return undefined
  }
}

/** The furthest folder up to `stop` with a manifest, such as the workspace around a package. */
export function outermostRoot(root: string, stop: string): string {
  while (root !== stop) {
    const up = projectRoot(root, stop)
    if (!up) break
    root = up
  }
  return root
}

/** Where a project's Blood version is pinned: the workspace around it, up to `stop`, else the project itself. */
export function pinRoot(root: string, stop: string): string {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'workspace.blood'))) return dir
    if (dir === stop || dir === dirname(dir)) return root
  }
}

/** A file the compiler named: its paths are relative to the package or to a workspace around it, up to `stop`. */
export function locate(path: string, root: string, stop: string): string | undefined {
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, path))) return join(dir, path)
    if (dir === stop || dir === dirname(dir)) return undefined
  }
}

/** Runs the compiler and collects what it prints. Aborting stops the process; the promise then still resolves. `env` adds to the environment. */
export function capture(command: string, args: string[], cwd: string, signal?: AbortSignal, env?: Record<string, string>) {
  return new Promise<{ out: string; err: string }>((done, fail) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = [], err: Buffer[] = []
    const stop = () => { child.kill() }
    child.stdout.on('data', d => out.push(d))
    child.stderr.on('data', d => err.push(d))
    if (signal?.aborted) stop()
    signal?.addEventListener('abort', stop)
    child.on('error', e => { signal?.removeEventListener('abort', stop); fail(e) })
    child.on('close', () => { signal?.removeEventListener('abort', stop); done({ out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() }) })
  })
}

/** Splits what someone typed into arguments, like a shell: quotes group, a backslash keeps the next character. Undefined when a quote is left open. */
export function splitArguments(text: string): string[] | undefined {
  const out: string[] = []
  let word: string | undefined, quote = ''
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && quote !== "'" && i + 1 < text.length && (!quote || '"\\'.includes(text[i + 1]))) word = (word ?? '') + text[++i]
    else if (quote) { if (c === quote) quote = ''; else word += c }
    else if (c === '"' || c === "'") { quote = c; word ??= '' }
    else if (/\s/.test(c)) { if (word != null) out.push(word); word = undefined }
    else word = (word ?? '') + c
  }
  if (quote) return undefined
  if (word != null) out.push(word)
  return out
}
