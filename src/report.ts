/** Reads what `blood --json test` prints. */
export type Outcome = 'passed' | 'failed' | 'errored'
export type TestResult = {
  name: string
  outcome: Outcome
  message: string
  /** Where the failure is, as the compiler printed it: a path relative to the project and a 1-based line. */
  at?: { path: string; line: number }
  /** Token for `blood test --replay`, for tests that take random input. */
  replay?: string
  engine?: string
  output: string
}
export type Report = { results: TestResult[]; /** Problems that belong to no single test. */ problems: string[] }

export function location(text: string): TestResult['at'] {
  const m = /(?:--> |\()([^\s()]+\.blood):(\d+)/.exec(text)
  return m ? { path: m[1], line: Number(m[2]) } : undefined
}

/** Puts what was compared first: editors show only the first line next to the code. */
function readable(detail: string): string {
  const m = /^blood failure: assert failed in .* \(([^()]+:\d+)\)\n([\s\S]*\S)/.exec(detail)
  return m ? `${m[2]}\n\nassert failed at ${m[1]}` : detail
}

function variables(frames: any[]): string {
  const locals = (frames?.[0]?.locals ?? []).map((l: any) => `  ${l.name} = ${l.value}`)
  return locals.length ? `\n\nValues:\n${locals.join('\n')}` : ''
}

export type Listing = { names: string[]; /** Why no test could be listed, or why some may be missing. */ problems: string[] }

/** Reads what `blood --json test --list` prints; undefined when it is something else. */
export function readListing(text: string): Listing | undefined {
  let json: any
  try { json = JSON.parse(text) } catch { return undefined }
  if (!Array.isArray(json?.choices)) return undefined
  const names: string[] = json.choices.map((c: any) => String(c.name))
  // A listed test that does not compile says so again when it runs.
  const problems = (json.refusals ?? []).filter((r: any) => r.why !== 'no matching tests' && !names.includes(r.name)).map((r: any) => String(r.why))
  return { names, problems }
}

/** The function around a line, from the file's symbols. */
export const functionAt = <T extends { kind: string; line: number; endLine: number }>(symbols: T[], line: number) =>
  symbols.find(s => s.kind === 'fn' && s.line <= line && line <= s.endLine)

/** Returns undefined when the text is not a test report. */
export function readReport(text: string): Report | undefined {
  let json: any
  try { json = JSON.parse(text) } catch { return undefined }
  if (!Array.isArray(json?.choices)) return undefined
  const results: TestResult[] = json.choices.map((c: any): TestResult => {
    const o = c.observation
    if (!o) return { name: c.name, outcome: 'errored', message: c.refusal || 'The test did not run.', at: location(c.refusal ?? ''), output: '' }
    const output = [o.stdout, o.stderr].filter(Boolean).join('\n')
    if (o.stop === 'Complete') return { name: c.name, outcome: 'passed', message: '', output }
    const detail = (o.detail || `The test stopped: ${o.stop}`).trim()
    return {
      name: c.name, outcome: 'failed', output, at: location(detail),
      message: readable(detail) + variables(o.frames),
      replay: o.reduced || o.original || undefined, engine: o.engine,
    }
  })
  const named = new Set(results.map(r => r.name))
  const problems = (json.refusals ?? []).filter((r: any) => !named.has(r.name))
  for (const r of problems) if (r.why === 'unknown test target') results.push({ name: r.name, outcome: 'errored', message: 'The compiler does not know this test. Save the file and try again.', output: '' })
  return { results, problems: problems.filter((r: any) => r.why !== 'unknown test target').map((r: any) => String(r.why)) }
}
