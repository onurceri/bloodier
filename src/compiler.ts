import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'

const exe = process.platform === 'win32' ? 'blood.exe' : 'blood'

function runnable(path: string): boolean {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
}

/** The `blood` compiler: the setting, else PATH, else the installer's default folder. */
export function findCompiler(setting: string, pathVar: string | undefined, home: string): string | undefined {
  if (setting) return runnable(setting) ? setting : undefined
  const dirs = [...(pathVar ?? '').split(delimiter).filter(Boolean), join(home, '.blood', 'bin')]
  return dirs.map(d => join(d, exe)).find(runnable)
}

/** The nearest folder at or above `file` with a Blood manifest, not going above `stop`. */
export function projectRoot(file: string, stop: string): string | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'package.blood')) || existsSync(join(dir, 'workspace.blood'))) return dir
    if (dir === stop || dir === dirname(dir)) return undefined
  }
}
