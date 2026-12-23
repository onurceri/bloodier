// Formats off the extension host's thread, with a stack deep enough for heavily nested code.
import { parentPort, workerData } from 'node:worker_threads'
import { init, format } from './formatter.mjs'
const ready = init(workerData.runtime, workerData.grammar)
parentPort.on('message', async ({ id, text, printWidth }) => {
  try {
    await ready
    parentPort.postMessage({ id, text: format(text, { printWidth }) })
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message ?? e) })
  }
})
