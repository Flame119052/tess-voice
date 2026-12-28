import { join } from 'node:path'
import type { TranscribeModel } from 'transcribe-cpp'
import { Decoder } from './decoder.js'
import { releaseFor } from './models.js'
import { verify } from './store.js'
import type { Ready, Reply, Request } from './protocol.js'

let loading: Promise<TranscribeModel> | undefined
let decoder: Decoder | undefined

const send = (reply: Reply | Ready) => process.send!(reply)

async function load(root: string, modelId: string) {
  const release = releaseFor(modelId)
  if (!(await verify(root, release))) {
    throw new Error(`Download ${release.name} in Models before dictating.`)
  }
  const speech = await import('transcribe-cpp')
  const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64'
  const backendOverride = process.env.TESS_RECOGNITION_BACKEND
  const backend =
    backendOverride === 'auto' ||
    backendOverride === 'metal' ||
    backendOverride === 'cpu' ||
    backendOverride === 'cpu_accel'
      ? backendOverride
      : appleSilicon
        ? 'auto'
        : 'cpu'
  const noMmap = process.env.TESS_RECOGNITION_NO_MMAP === '1'
  return speech.TranscribeModel.load(join(root, release.filename), {
    backend,
    ...(noMmap ? { noMmap: true } : {}),
  })
}

function getOrLoad(root: string, modelId: string) {
  if (!loading) {
    const pending = load(root, modelId)
    loading = pending
    pending.catch(() => {
      if (loading === pending) loading = undefined
    })
  }
  return loading
}

// Unloading native libraries during an outstanding inference can race their worker threads.
process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'))
process.on('message', async (request: Request) => {
  if (request.kind === 'prepare') {
    // A real utterance may arrive mid-load. Share the work, never the decoder.
    const ok = await getOrLoad(request.root, request.modelId).then(
      () => true,
      () => false,
    )
    send({ kind: 'prepared', ok })
    return
  }
  const id = request.kind === 'begin' ? request.options.id : request.id
  try {
    if (request.kind === 'begin') {
      const { options, root } = request
      decoder = new Decoder(await getOrLoad(root, options.modelId), options)
      send({ kind: 'ack', id })
      return
    }
    if (!decoder || id !== decoder.result.id) throw new Error('This recording is no longer active.')
    const active = decoder
    let preview
    try {
      preview = await active.push(request.pcm, request.final, request.skipPreview)
    } catch (error) {
      if (decoder === active) decoder = undefined
      try {
        active.dispose()
      } catch {
        // Preserve the original push failure for the error reply.
      }
      throw error
    }
    if (request.final) {
      const { result } = active
      if (decoder === active) decoder = undefined
      active.dispose()
      send({ kind: 'final', id, result })
    } else {
      send({ kind: 'ack', id, preview })
    }
  } catch (error) {
    send({
      kind: 'error',
      id,
      message: error instanceof Error ? error.message : 'Local dictation failed.',
    })
  }
})
