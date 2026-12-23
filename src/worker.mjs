// Parses and formats off the extension host's thread, with a stack deep enough for heavily nested code.
import { parentPort, workerData } from 'node:worker_threads'
import { init, format, findTests } from './formatter.mjs'
const ready = init(workerData.runtime, workerData.grammar)
parentPort.on('message', async ({ id, kind, text, printWidth }) => {
  try {
    await ready
    parentPort.postMessage({ id, value: kind === 'tests' ? findTests(text) : format(text, { printWidth }) })
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message ?? e) })
  }
})
