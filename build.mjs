import { cpSync, rmSync } from 'node:fs'
import { build } from 'esbuild'

rmSync('dist', { recursive: true, force: true })
const common = { bundle: true, platform: 'node', target: 'node20', minify: true, outdir: 'dist', logLevel: 'warning' }
await Promise.all([
  build({ ...common, entryPoints: ['src/extension.ts'], format: 'cjs', external: ['vscode'] }),
  // ES modules, so `import.meta.url` still points at dist/ when they run.
  build({ ...common, entryPoints: ['src/worker.mjs', 'src/cli.mjs'], format: 'esm', outExtension: { '.js': '.mjs' } }),
])
cpSync('node_modules/web-tree-sitter/web-tree-sitter.wasm', 'dist/web-tree-sitter.wasm')
cpSync('assets/tree-sitter-blood.wasm', 'dist/tree-sitter-blood.wasm')
cpSync('src/blood_str.py', 'dist/blood_str.py')
