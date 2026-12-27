import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

const TIMEOUT_MS = 20_000

export type FoundTest = { id: string; name: string; line: number; endLine: number; /** Takes random input. */ random: boolean }
export type Spot = { line: number; start: number; end: number }
export type FoundSymbol = { name: string; kind: string; line: number; endLine: number; at: Spot }
export type Lines = { start: number; end: number }
export type Pos = { line: number; character: number }
export type Span = { start: Pos; end: Pos }
export type PostfixTarget = { expr: string; prefix: string; start: Pos; dot: Pos; end: Pos; standalone: boolean; kind: string; braced: boolean }
export type FileIndex = { symbols: FoundSymbol[]; uses: Record<string, Spot[]> }
export type FoundCall = { callee: string; word: string; at: Spot }
type Reply<T> = { id: number; value?: T; error?: string }

/** Runs the formatter and the parser on their own thread; a crashed or stuck thread is replaced on the next request. */
export class Engine {
  private worker: Worker | undefined
  private waiting = new Map<number, (r: Reply<any>) => void>()
  private nextId = 0
  constructor(private dist: string) {}

  format(text: string, printWidth: number, ranges?: Lines[]) { return this.request<string | null>({ kind: 'format', text, printWidth, ranges }) }
  findTests(text: string) { return this.request<FoundTest[]>({ kind: 'tests', text }) }
  async symbols(text: string) { return (await this.request<FoundSymbol[]>({ kind: 'symbols', text })).value ?? [] }
  async uses(text: string, word: string) { return (await this.request<Spot[]>({ kind: 'name', text, word })).value ?? [] }
  async index(text: string, words: string[]) { return (await this.request<FileIndex>({ kind: 'index', text, words })).value ?? { symbols: [], uses: {} } }
  async selectionRanges(text: string, positions: Pos[]) { return (await this.request<Span[][]>({ kind: 'selection', text, positions })).value ?? [] }
  async postfix(text: string, line: number, character: number) { return (await this.request<PostfixTarget | null>({ kind: 'postfix', text, line, character })).value ?? null }
  async calls(text: string, fromLine: number, toLine: number) { return (await this.request<FoundCall[]>({ kind: 'calls', text, fromLine, toLine })).value ?? [] }

  private async request<T>(message: object): Promise<{ value?: T; error?: string }> {
    const id = this.nextId++
    let timer: NodeJS.Timeout | undefined
    const reply = await new Promise<Reply<T>>(done => {
      this.waiting.set(id, done)
      timer = setTimeout(() => {
        done({ id, error: 'It took too long.' })
        this.dispose() // the next request starts a fresh thread
      }, TIMEOUT_MS)
      this.start().postMessage({ id, ...message })
    })
    clearTimeout(timer)
    return reply
  }

  private start(): Worker {
    if (this.worker) return this.worker
    const worker = new Worker(join(this.dist, 'worker.mjs'), {
      workerData: { runtime: join(this.dist, 'web-tree-sitter.wasm'), grammar: join(this.dist, 'tree-sitter-blood.wasm') },
      resourceLimits: { stackSizeMb: 32 },
    })
    const fail = (error: string) => { if (this.worker === worker) this.stop(error) }
    worker.on('message', (r: Reply<any>) => { this.waiting.get(r.id)?.(r); this.waiting.delete(r.id) })
    worker.on('error', e => fail(String(e)))
    worker.on('exit', () => fail('The worker stopped.'))
    return (this.worker = worker)
  }

  private stop(error: string) {
    const worker = this.worker
    this.worker = undefined
    for (const [id, done] of this.waiting) done({ id, error })
    this.waiting.clear()
    void worker?.terminate()
  }

  dispose() { this.stop('The worker was stopped.') }
}
