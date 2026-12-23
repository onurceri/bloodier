// Installs the packaged extension into a throwaway VS Code profile and runs index.cjs inside it.
// Needs VS Code and the blood compiler. usage: node test/vscode/run.mjs [bloodier-x.y.z.vsix]
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url)), root = resolve(here, '../..')
const app = process.env.VSCODE_APP ?? '/Applications/Visual Studio Code.app/Contents'
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const vsix = resolve(process.argv[2] ?? join(root, `bloodier-${version}.vsix`))
const dir = mkdtempSync(join(tmpdir(), 'bloodier-vscode-'))
const at = (...p) => join(dir, ...p)
const file = (path, text) => { mkdirSync(join(at(path), '..'), { recursive: true }); writeFileSync(at(path), text) }

file('user/User/settings.json', '{"telemetry.telemetryLevel":"off","update.mode":"none","extensions.autoUpdate":false}')
file('project/workspace.blood', 'Workspace {\n    members: ["hello"]\n}\n')
file('project/hello/package.blood', 'Package {\n    name: "hello"\n    version: "0.1.0"\n    entry: "hello.main"\n}\n')
file('project/hello/main.blood', 'namespace hello\npub fn main() {}\n')
let code = 1
try {
  const env = { ...process.env, BLOODIER_PROJECT: at('project'), BLOODIER_RESULT: at('result.txt') }
  const dirs = ['--user-data-dir', at('user'), '--extensions-dir', at('extensions')]
  execFileSync(join(app, 'Resources/app/bin/code'), [...dirs, '--install-extension', vsix], { stdio: ['ignore', 'ignore', 'pipe'] })
  const log = []
  const child = spawn(join(app, 'MacOS/Code'), [at('project'), ...dirs, `--extensionDevelopmentPath=${here}`, `--extensionTestsPath=${join(here, 'index.cjs')}`,
    '--enable-proposed-api=bloodier.bloodier-checks', '--disable-workspace-trust', '--skip-welcome', '--disable-gpu'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  for (const s of [child.stdout, child.stderr]) s.on('data', d => log.push(d))
  const timer = setTimeout(() => child.kill(), 90_000)
  await new Promise(done => child.on('close', done))
  clearTimeout(timer)
  if (existsSync(at('result.txt'))) {
    const result = readFileSync(at('result.txt'), 'utf8')
    process.stdout.write(result)
    code = result.includes('FAIL') ? 1 : 0
  } else console.error('No result. VS Code said:\n' + Buffer.concat(log).toString().slice(-3000))
} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) }
process.exitCode = code
