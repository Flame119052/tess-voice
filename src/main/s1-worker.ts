import { join } from 'node:path'
import { verify } from '../recognition/store.js'
import { S1_MODEL, S1_NAME } from '../shared/normalizer.js'
import type { CleanupReply, CleanupRequest } from './s1.js'
import {
  kvCacheTypeOptions,
  resolveS1Config,
  requiredContextSize,
  selectContextSize,
  S1_MAX_PASSAGE_CHARS,
  S1_MAX_PASSAGE_TOKENS,
} from './s1-config.js'
import { s1Prefix, s1Suffix, tokenizedPassages } from './s1-prompt.js'

type WorkerMessage =
  CleanupRequest | { prepare: true; root: string } | { releaseContext: true } | { unload: true }

interface LoadedRuntime {
  normalize: (request: CleanupRequest) => Promise<string>
  releaseContext: () => Promise<void>
  dispose: () => Promise<void>
}

async function load(root: string): Promise<LoadedRuntime> {
  if (!(await verify(root, S1_MODEL))) throw new Error('Install ' + S1_NAME + ' in Dictate first.')
  const config = resolveS1Config()
  const { getLlama, LlamaCompletion, LlamaLogLevel } = await import('node-llama-cpp')
  const llama = await getLlama({
    gpu: config.gpu,
    build: 'never',
    logLevel: LlamaLogLevel.disabled,
    maxThreads: 1,
  })
  let model: Awaited<ReturnType<typeof llama.loadModel>> | undefined
  try {
    model = await llama.loadModel({
      modelPath: join(root, S1_MODEL.filename),
      useMmap: config.useMmap,
      lazyMode: config.lazyMode,
    })
  } catch (error) {
    await llama.dispose()
    throw error
  }

  const kvOptions = kvCacheTypeOptions(config.kvType)
  const createCtx = (contextSize: number) =>
    model!.createContext({
      contextSize,
      threads: 1,
      batchSize: Math.min(config.batchSize, contextSize),
      flashAttention: config.flashAttention,
      ...kvOptions,
    })

  type Context = Awaited<ReturnType<typeof createCtx>>
  let activeContext: Context | undefined
  let activeSequence: ReturnType<Context['getSequence']> | undefined
  let activeCompletion: InstanceType<typeof LlamaCompletion> | undefined

  const ensureBaseContext = async () => {
    if (activeContext && activeSequence && activeCompletion) {
      return { context: activeContext, sequence: activeSequence, completion: activeCompletion }
    }
    const context = await createCtx(config.contextSize)
    const sequence = context.getSequence()
    const completion = new LlamaCompletion({ contextSequence: sequence })
    activeContext = context
    activeSequence = sequence
    activeCompletion = completion
    return { context, sequence, completion }
  }

  const releaseContext = async () => {
    const context = activeContext
    activeContext = undefined
    activeSequence = undefined
    activeCompletion = undefined
    await context?.dispose()
  }

  // Warm the base compact context right away so prepare() leaves the worker ready.
  await ensureBaseContext()

  const suffix = model.tokenize(s1Suffix, true)

  const normalize = async ({ text, style }: CleanupRequest) => {
    const prefix = model!.tokenize(s1Prefix(style), true)
    // Only trusted delimiters are special tokens. Dictation is always literal text.
    const chunks = tokenizedPassages(
      text,
      (chunk) => model!.tokenize(chunk, false),
      S1_MAX_PASSAGE_CHARS,
      S1_MAX_PASSAGE_TOKENS,
    )
    if (chunks.length === 0) return text

    let maxRequired = 0
    for (const chunk of chunks) {
      const needed = requiredContextSize(prefix.length, chunk.tokens.length, suffix.length)
      if (needed > maxRequired) maxRequired = needed
    }
    const plan = selectContextSize(maxRequired, config.contextSize, config.maxContextSize)

    let context: Awaited<ReturnType<typeof model.createContext>>
    let sequence: ReturnType<typeof context.getSequence>
    let completion: InstanceType<typeof LlamaCompletion>
    let escalated = false

    if (plan.escalated) {
      // Avoid holding the compact and escalated KV caches simultaneously.
      await releaseContext()
      context = await createCtx(plan.contextSize)
      sequence = context.getSequence()
      completion = new LlamaCompletion({ contextSequence: sequence })
      escalated = true
    } else {
      const base = await ensureBaseContext()
      context = base.context
      sequence = base.sequence
      completion = base.completion
    }

    const output: string[] = []
    try {
      for (const { text: part, tokens: input } of chunks) {
        const prompt = [...prefix, ...input, ...suffix]
        try {
          const { response, metadata } = await completion.generateCompletionWithMeta(prompt, {
            temperature: 0,
            repeatPenalty: false,
            maxTokens: Math.min(input.length * 2 + 96, context.contextSize - prompt.length - 1),
            disableContextShift: true,
          })
          if (
            metadata.stopReason === 'maxTokens' ||
            metadata.stopReason === 'abort' ||
            /<\/?think>|<\|im_(start|end)\|>/.test(response)
          ) {
            throw new Error(S1_NAME + ' could not complete this transcript.')
          }
          output.push(response.trim() || part)
        } finally {
          if (config.prefixCache && !escalated) {
            // Keep shared prefix KV intact across calls; erase the variable suffix.
            if (sequence.nextTokenIndex > prefix.length) {
              await sequence.eraseContextTokenRanges([
                { start: prefix.length, end: sequence.nextTokenIndex },
              ])
            }
          } else {
            await sequence.clearHistory()
          }
        }
      }
      return output.join(' ')
    } finally {
      if (escalated) await context.dispose()
    }
  }

  const dispose = async () => {
    await releaseContext()
    await model?.dispose()
    await llama.dispose()
  }

  return { normalize, releaseContext, dispose }
}

let loading: Promise<LoadedRuntime> | undefined
const getOrLoad = (root: string) => {
  if (!loading) {
    const promise = load(root)
    loading = promise
    promise.catch(() => {
      if (loading === promise) loading = undefined
    })
  }
  return loading
}

process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'))
process.on('message', async (request: WorkerMessage) => {
  if ('releaseContext' in request) {
    if (loading) {
      try {
        const runtime = await loading
        await runtime.releaseContext()
      } catch {
        // Ignore if loading failed; loading has already been cleared.
      }
    }
    process.send?.({ releasedContext: true })
    return
  }
  if ('unload' in request) {
    const current = loading
    loading = undefined
    if (current) {
      try {
        const runtime = await current
        await runtime.dispose()
      } catch {
        // Ignore disposal errors on unload.
      }
    }
    process.send?.({ unloaded: true })
    return
  }

  const runtimePromise = getOrLoad(request.root)
  if ('prepare' in request) {
    process.send?.({
      prepared: await runtimePromise.then(
        () => true,
        () => false,
      ),
    })
    return
  }
  const reply: CleanupReply = { id: request.id }
  try {
    const runtime = await runtimePromise
    reply.text = await runtime.normalize(request)
  } catch (error) {
    reply.error = error instanceof Error ? error.message : S1_NAME + ' failed.'
  }
  process.send?.(reply)
})
