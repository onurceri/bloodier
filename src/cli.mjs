// bloodier [--check | --write] FILE...   Without a flag, prints the formatted source.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { init, format } from './formatter.mjs'

const asset = name => fileURLToPath(new URL(name, import.meta.url))
const args = process.argv.slice(2)
const files = args.filter(a => !a.startsWith('--'))
const flags = args.filter(a => a.startsWith('--'))
const unknown = flags.find(f => f !== '--check' && f !== '--write')
async function main() {
  if (!files.length || unknown || flags.length > 1) {
    console.error('usage: bloodier [--check | --write] FILE...')
    return 2
  }
  await init(asset('web-tree-sitter.wasm'), asset('tree-sitter-blood.wasm'))
  let code = 0
  for (const f of files) {
    let src, out = null
    try { src = readFileSync(f, 'utf8') } catch (e) { console.error(`${f}: ${e.message}`); code = 2; continue }
    try { out = format(src) } catch { /* too deeply nested: reported below */ }
    if (out == null) { console.error(`${f}: left unchanged, could not format it safely`); code = 2; continue }
    if (!flags.length) process.stdout.write(out)
    else if (out !== src) {
      if (flags[0] === '--write') {
        try { writeFileSync(f, out); console.log(`formatted ${f}`) } catch (e) { console.error(`${f}: ${e.message}`); code = 2 }
      }
      else { console.log(`not formatted: ${f}`); code ||= 1 }
    }
  }
  return code
}
main().then(c => { process.exitCode = c })
