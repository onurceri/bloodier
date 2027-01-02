import { capture } from './compiler'

/** A project that pins a Blood version the compiler does not switch to on its own, so it refuses every command there. */
export type Refusal = { version: string; /** What the compiler said. */ reason: string; /** The pinned version is on this computer. */ installed: boolean }
type Answer = { env?: Record<string, string>; refusal?: Refusal }
type Options = {
  /** The compiler, when there is one and the workspace is trusted. */
  compiler: () => string | undefined
  /** The version the user agreed to run in this project. */
  chosen: (root: string) => string | undefined
  refused: (root: string, refusal: Refusal) => void
}

/** Reads why the compiler refused to start in a project; undefined when it did start or stopped for another reason. */
export function readRefusal(err: string): { version: string; reason: string } | undefined {
  const m = /^blood: (?:.* pins Blood (\d+\.\d+\.\d+), which is older than |toolchain (\d+\.\d+\.\d+) is not installed).*/m.exec(err)
  return m ? { version: m[1] ?? m[2], reason: m[0].replace(/^blood: /, '') } : undefined
}

/**
 * Decides which Blood version runs in each project. A manifest can pin one (`toolchain: "0.0.26"`), and each
 * release has an oldest version it switches to on its own. It runs an older one only when `BLOOD_TOOLCHAIN` names it,
 * because that says the user trusts the project. Bloodier sets it only for a version the user chose.
 */
export class Toolchains {
  private answers = new Map<string, Promise<Answer>>()
  constructor(private options: Options) {}

  /** What to add to the environment of a command in `root`. */
  async env(root: string): Promise<Record<string, string> | undefined> {
    return (await this.answer(root)).env
  }

  /** Forgets the answers, because the compiler or a choice changed. */
  clear() { this.answers.clear() }

  /** Asks again for the projects seen so far, because a manifest changed. True when an answer is different now. */
  async recheck(): Promise<boolean> {
    const before = [...this.answers]
    this.clear()
    const changed = await Promise.all(before.map(async ([root, old]) => JSON.stringify(await old) !== JSON.stringify(await this.answer(root))))
    return changed.includes(true)
  }

  private answer(root: string): Promise<Answer> {
    const command = this.options.compiler()
    if (!command) return Promise.resolve({})
    let answer = this.answers.get(root)
    if (!answer) this.answers.set(root, answer = this.ask(command, root))
    return answer
  }

  private async ask(command: string, root: string): Promise<Answer> {
    // The compiler picks the version before it reads anything else, so asking for help is enough, and quick.
    const start = async (env?: Record<string, string>) => {
      try { return readRefusal((await capture(command, ['map', '--help'], root, undefined, env)).err) } catch { return undefined }
    }
    const refusal = await start()
    if (!refusal) return {}
    const env = { BLOOD_TOOLCHAIN: refusal.version }
    const missing = await start(env)
    if (!missing && this.options.chosen(root) === refusal.version) return { env }
    const result = { version: refusal.version, reason: missing?.reason ?? refusal.reason, installed: !missing }
    this.options.refused(root, result)
    return { refusal: result }
  }
}
