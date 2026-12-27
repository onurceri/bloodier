/** Reads what `blood --json lint` prints. */
export type Finding = {
  rule: string
  symbol: string
  warning: boolean
  message: string
  suggestion: string
  fixable: boolean
  /** It is about the whole symbol, not one place in it. */
  whole: boolean
  /** Where it is: a path relative to the project and offsets in UTF-8 bytes. Blood before 0.0.25 leaves it out for a whole symbol. */
  at?: { path: string; from: number; to: number }
}

/** Returns undefined when the text is not a lint report, for example because the project has errors. */
export function readLints(text: string): Finding[] | undefined {
  let json: any
  try { json = JSON.parse(text) } catch { return undefined }
  if (!Array.isArray(json?.findings)) return undefined
  return json.findings.map((f: any): Finding => ({
    rule: String(f.rule), symbol: String(f.def_name), warning: f.severity === 'warning', message: String(f.message),
    suggestion: f.suggestion ?? '', fixable: f.fixable === true, whole: !f.span?.file || f.site?.kind === 'whole',
    at: f.span?.file ? { path: f.span.file, from: f.span.byte_lo, to: f.span.byte_hi } : undefined,
  }))
}

/** The first line of a byte range, as offsets in the string: a finding's range can cover the rest of a block. */
export function firstLine(text: string, from: number, to: number): [number, number] {
  const bytes = Buffer.from(text)
  const start = bytes.subarray(0, from).toString().length
  const line = bytes.subarray(from, to).toString().split(/\r?\n/, 1)[0].trimEnd()
  return [start, start + line.length]
}

/** Where to put `_` to mark an unused local, when that is all it takes: the name must appear nowhere else in its block. */
export function unusedLocal(f: Finding, text: string): number | undefined {
  const name = f.rule === 'unused_local' && f.at && /`([A-Za-z]\w*)`/.exec(f.message)?.[1]
  if (!name) return undefined
  const [start] = firstLine(text, f.at!.from, f.at!.to)
  const block = Buffer.from(text).subarray(f.at!.from, f.at!.to).toString()
  const found = [...block.matchAll(new RegExp(`\\b${name}\\b`, 'g'))]
  return found.length === 1 && /^let\s/.test(block) ? start + found[0].index : undefined
}
