// Installs the packaged extension into a throwaway VS Code profile and runs index.cjs inside it,
// once per group of steps. `editor` needs the window focus, so it runs before the others, which run together.
// Needs VS Code and the blood compiler: the first one on PATH, or BLOOD=/path/to/blood. PARTS=language runs one group only. usage: node test/vscode/run.mjs [bloodier-x.y.z.vsix]
import { execFile, execFileSync, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const here = fileURLToPath(new URL('.', import.meta.url)), root = resolve(here, '../..')
const app = process.env.VSCODE_APP ?? '/Applications/Visual Studio Code.app/Contents'
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const vsix = resolve(process.argv[2] ?? join(root, `bloodier-${version}.vsix`))
const runnable = path => { try { accessSync(path, constants.X_OK); return true } catch { return false } }
const blood = process.env.BLOOD ? resolve(process.env.BLOOD) : (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(d => resolve(d, 'blood')).find(runnable)
if (!blood || !runnable(blood)) { console.error(`No blood compiler at ${blood ?? 'any folder on PATH'}. Set BLOOD=/path/to/blood.`); process.exit(2) }
console.log(`${execFileSync(blood, ['--version'], { cwd: tmpdir(), encoding: 'utf8' }).trim()} at ${blood}`)
const parts = process.env.PARTS?.split(',') ?? ['editor', 'language', 'tests']

async function run(part) {
  const dir = mkdtempSync(join(tmpdir(), 'bloodier-vscode-'))
  const at = (...p) => join(dir, ...p)
  const file = (path, text) => { mkdirSync(join(at(path), '..'), { recursive: true }); writeFileSync(at(path), text) }
  try {
    // VS Code can read PATH from the login shell again, so the setting names the compiler.
    file('user/User/settings.json', JSON.stringify({ 'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'extensions.autoUpdate': false, 'bloodier.compilerPath': blood }))
    file('project/workspace.blood', 'Workspace {\n    members: ["hello"]\n}\n')
    file('project/hello/package.blood', 'Package {\n    name: "hello"\n    version: "0.1.0"\n    entry: "hello.main"\n}\n')
    file('project/hello/main.blood', 'namespace hello\npub fn main() {}\n')
    const env = { ...process.env, BLOODIER_PROJECT: at('project'), BLOODIER_RESULT: at('result.txt'), BLOODIER_PART: part }
    const dirs = ['--user-data-dir', at('user'), '--extensions-dir', at('extensions')]
    await promisify(execFile)(join(app, 'Resources/app/bin/code'), [...dirs, '--install-extension', vsix])
    const log = []
    const child = spawn(join(app, 'MacOS/Code'), [at('project'), ...dirs, `--extensionDevelopmentPath=${here}`, `--extensionTestsPath=${join(here, 'index.cjs')}`,
      '--enable-proposed-api=bloodier.bloodier-checks', '--disable-workspace-trust', '--skip-welcome', '--disable-gpu'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    for (const s of [child.stdout, child.stderr]) s.on('data', d => log.push(d))
    const timer = setTimeout(() => child.kill(), 90_000)
    await new Promise(done => child.on('close', done))
    clearTimeout(timer)
    const result = existsSync(at('result.txt')) ? readFileSync(at('result.txt'), 'utf8') : ''
    const finished = result.endsWith('done\n')
    process.stdout.write(`${part}:\n${result.replace(/done\n$/, '')}`)
    const ours = readdirSync(at('user', 'logs'), { recursive: true }).filter(f => /Bloodier\.log$/.test(f)).map(f => readFileSync(at('user', 'logs', f), 'utf8')).join('')
    if (result.includes('FAIL')) console.error(`Bloodier's log:\n${ours.slice(-3000)}`)
    if (!finished) console.error(`FAIL ${part} did not finish. VS Code said:\n` + Buffer.concat(log).toString().slice(-1500))
    return finished && !result.includes('FAIL')
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
}
const passed = []
if (parts.includes('editor')) passed.push(await run('editor'))
passed.push(...await Promise.all(parts.filter(p => p !== 'editor').map(run)))
process.exitCode = passed.every(Boolean) ? 0 : 1
