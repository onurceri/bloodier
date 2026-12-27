// Parses and formats off the extension host's thread, with a stack deep enough for heavily nested code.
import { parentPort, workerData } from 'node:worker_threads'
import { init, format, formatRanges, findTests } from './formatter.mjs'
import { findCalls, findName, findSymbols, indexFile, postfixTarget, selectionRanges } from './symbols.mjs'
const ready = init(workerData.runtime, workerData.grammar)
const jobs = {
  format: m => m.ranges ? formatRanges(m.text, m.ranges, m) : format(m.text, m),
  tests: m => findTests(m.text),
  symbols: m => findSymbols(m.text),
  name: m => findName(m.text, m.word),
  index: m => indexFile(m.text, m.words),
  selection: m => selectionRanges(m.text, m.positions),
  postfix: m => postfixTarget(m.text, m.line, m.character),
  calls: m => findCalls(m.text, m.fromLine, m.toLine),
}
parentPort.on('message', async ({ id, kind, ...message }) => {
  try {
    await ready
    parentPort.postMessage({ id, value: jobs[kind](message) })
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message ?? e) })
  }
})
