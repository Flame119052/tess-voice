import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  applyLessons,
  assessVoice,
  checkVoice,
  learnLesson,
  removeWording,
  readLessons,
  readVoiceProfile,
  rescoreVoice,
  validateTrainingClip,
  type Lesson,
  type VoiceProfile,
  type TrainingClip,
} from '../learning/index.js'
import type { Transcript } from '../recognition/index.js'
import { align, identifiers, times, words } from '../learning/alignment.js'
import type { Library } from './library.js'
import { WaveRecording } from './audio.js'

type Clip = TrainingClip & { model: string; language: string; corrected: string }
const text = z.string().trim().min(1).max(1000)
const maxSamples = 16000 * 20

// Training inputs live only in this object. Closing the sheet, cancelling or
// completing training destroys them. Only coefficients and explicit corrections
// may survive an app restart.
export class PersonalVoice {
  private profile?: VoiceProfile
  private lessons: Lesson[]
  private clips: Clip[] = []
  private pending?: Clip
  private expire?: NodeJS.Timeout
  constructor(private library: Pick<Library, 'readPersonal' | 'writePersonal'>) {
    this.profile = readVoiceProfile(library.readPersonal('voice'))
    this.lessons = readLessons(library.readPersonal('lessons'))
  }
  state() {
    const p = this.profile
    return {
      approved: this.clips.length,
      adjusted: this.clips.filter(
        (clip) => align(words(clip.transcript.text), words(clip.reviewed)).errors > 0,
      ).length,
      whole: this.clips.some(
        ({ transcript, pcm }) =>
          !times(transcript, words(transcript.text), pcm.length) &&
          !transcript.words?.some((word) => word.startMs !== undefined || word.endMs !== undefined),
      ),
      profile: p
        ? {
            clips: p.clips,
            model: p.modelId,
            heads: p.heads.length,
            metrics: p.metrics,
            pairs: p.heads.map(({ before, after, whole }) => ({ before, after, whole })),
          }
        : null,
      lessons: this.lessons,
    }
  }
  applies(modelId: string) {
    return !!this.profile?.heads.length && this.profile.modelId === modelId
  }
  adapt(result: Transcript, pcm: Float32Array, modelId: string, signal: AbortSignal) {
    if (!this.profile || !this.applies(modelId)) return result.text
    return rescoreVoice(this.profile, result, pcm, { modelId, signal }).text
  }
  finish(text: string) {
    return this.lessons.length ? applyLessons(this.lessons, 's1', text) : text
  }
  // S1 can normalize a learned name back into ordinary words. Compare exact
  // occurrences only for terms introduced by this take's acoustic correction.
  // In a text-only profile, the head can include the entire sentence, so
  // protect capitalized words in the edit, not an unchanged opening verb.
  keepsLearnedNames(raw: string, adapted: string, cleaned: string) {
    if (raw === adapted || cleaned === adapted) return true
    const names = new Set<string>()
    for (const { before, after } of this.profile?.heads ?? []) {
      for (const edit of align(words(before), words(after)).edits)
        for (const word of words(edit.after))
          if (/^\p{Lu}/u.test(word.value)) names.add(word.value)
    }
    const counts = (value: string) => {
      const map = new Map<string, number>()
      const tokens = words(value)
      const ids = new Set(identifiers(tokens).map((w) => w.value))
      for (const word of tokens)
        if (names.has(word.value) || ids.has(word.value))
          map.set(word.value, (map.get(word.value) ?? 0) + 1)
      return map
    }
    const original = counts(raw),
      after = counts(cleaned)
    for (const [name, n] of counts(adapted)) {
      if (n > (original.get(name) ?? 0) && n !== (after.get(name) ?? 0)) return false
    }
    return true
  }
  stage(result: Transcript, pcm: Float32Array, model: string, language: string) {
    if (!pcm.length || pcm.length > maxSamples) throw Error('Use a short clip of up to 20 seconds.')
    if (this.clips.length >= 10) throw Error('Train or clear the current ten clips first.')
    if (this.clips.some((c) => c.model !== model))
      throw Error('Choose the original voice model or start a new set.')
    this.pending?.pcm.fill(0)
    this.pending = {
      model,
      language,
      transcript: result,
      pcm: pcm.slice(),
      reviewed: '',
      corrected: '',
      approved: false,
    }
    this.extend()
  }
  // Suggest a control only after the same short mishearing was reviewed in
  // two recordings. Never send this hint to recognition or persistent state.
  private contrast() {
    const counts = new Map<string, { phrase: string; clips: number }>()
    for (const clip of this.clips.slice(0, 8)) {
      const heard = words(clip.transcript.text)
      const seen = new Set<string>()
      for (const edit of align(heard, words(clip.reviewed)).edits) {
        const phrase = heard
          .slice(edit.from, edit.to)
          .map((w) => w.value)
          .join(' ')
        const source = phrase.normalize('NFC').toLowerCase()
        if (edit.to - edit.from > 3 || phrase.length > 40 || seen.has(source)) continue
        if (!/^[\p{L}\p{M}\p{N} ’'-]+$/u.test(phrase)) continue
        seen.add(source)
        const item = counts.get(source) ?? { phrase, clips: 0 }
        item.clips++
        counts.set(source, item)
      }
    }
    const first = [...counts.values()].sort((a, b) => b.clips - a.clips)[0]
    return first && first.clips >= 2 ? first.phrase : ''
  }
  approve(id: string, reviewed: string, corrected: string, approved: boolean) {
    const clip = this.pending
    if (!clip || clip.transcript.id !== id || approved !== true)
      throw Error('Review the current clip first.')
    if (!text.safeParse(reviewed).success)
      throw Error('Enter what you said, up to 1,000 characters.')
    const speech = reviewed.trim()
    if (speech.split(/\s+/).length > 80) throw Error('Use a clip with at most 80 words.')
    const finished = corrected.trim()
    if (finished && !text.safeParse(finished).success)
      throw Error('Use up to 1,000 characters for the optional export text.')
    const example = { ...clip, reviewed: speech, corrected: finished, approved: true }
    validateTrainingClip(example, this.clips)
    this.clips.push(example)
    this.pending = undefined
    this.extend()
    return { ...this.state(), contrast: this.contrast() }
  }
  // An Escape may race a completed recognizer response. Only destroy the
  // matching pending take. A later one and approved examples remain intact.
  cancelPending(id: string) {
    if (this.pending?.transcript.id !== id) return
    this.pending.pcm.fill(0)
    this.pending = undefined
    if (!this.clips.length) clearTimeout(this.expire)
  }
  discard(id: string) {
    if (this.pending?.transcript.id === id) this.cancelPending(id)
    else if (!this.pending && this.clips.at(-1)?.transcript.id === id) {
      this.clips.pop()!.pcm.fill(0)
    } else throw Error('That clip is no longer available.')
    if (this.clips.length) this.extend()
    else clearTimeout(this.expire)
    return { ...this.state(), contrast: this.contrast() }
  }
  check(id: string) {
    const clip = this.pending
    if (!clip || clip.transcript.id !== id) throw Error('Record a fresh test first.')
    try {
      if (!this.profile?.heads.length) throw Error('Train a profile before testing it.')
      const { text, reason } = checkVoice(this.profile, clip.transcript, clip.pcm, clip.model)
      return { before: clip.transcript.text, after: text, reason }
    } finally {
      this.cancelPending(id)
    }
  }
  train() {
    if (this.clips.length < 3)
      throw Error('Approve at least three examples. Try ten for a better check.')
    const modelId = this.clips[0].model
    const { profile: candidate, report } = assessVoice(this.clips, { modelId }, this.profile)
    const accepted =
      report.reason === 'improved' &&
      candidate.heads.length > 0 &&
      candidate.metrics.adaptedErrors < candidate.metrics.baselineErrors &&
      candidate.metrics.adaptedIdentifierErrors <= candidate.metrics.baselineIdentifierErrors
    if (accepted) {
      this.library.writePersonal('voice', candidate)
      this.profile = candidate
    }
    const result = { ...report, accepted, metrics: candidate.metrics, heads: candidate.heads.length }
    this.clear()
    return { ...this.state(), result }
  }
  teach(before: string, after: string, approved: boolean) {
    // Approved cleanup lessons are portable. S2 is a separate destination
    // for offline lesson export. The current app runs S1-mini locally.
    let next = this.lessons
    for (const stage of ['s1', 's2'] as const) {
      next = learnLesson(next, { stage, before, after, approved })
    }
    this.library.writePersonal('lessons', next)
    this.lessons = next
    return this.state()
  }
  unteach(id: string, approved: boolean) {
    const next = removeWording(this.lessons, id, approved)
    this.library.writePersonal('lessons', next)
    this.lessons = next
    return this.state()
  }
  async exportClips(directory: string, approved: boolean) {
    if (approved !== true || (!this.clips.length && !this.lessons.length))
      throw Error('Approve examples before exporting.')
    const dest = join(directory, 'tess-voice-lessons-' + crypto.randomUUID().slice(0, 8))
    const clips = this.clips
    await mkdir(dest, { mode: 0o700 })
    try {
      const flags = { flag: 'wx', mode: 0o600 }
      const lines: string[] = []
      for (const [index, clip] of clips.entries()) {
        const id = 'clip-' + String(index + 1).padStart(2, '0')
        const audio = id + '.wav'
        const wave = new WaveRecording()
        wave.append(clip.pcm)
        await writeFile(join(dest, audio), wave.finish(), flags)
        lines.push(
          JSON.stringify({
            id,
            consent: true,
            reviewed: true,
            language: clip.language.toLowerCase().split(/[-_]/)[0] || 'en',
            audio,
            transcript: clip.reviewed,
            raw: clip.transcript.text,
            identifiers: [
              ...new Set(
                identifiers(words(clip.reviewed + ' ' + clip.corrected)).map((word) => word.value),
              ),
            ].slice(0, 32),
            ...(clip.corrected ? { corrected: clip.corrected } : {}),
          }),
        )
      }
      if (lines.length) await writeFile(join(dest, 'lessons.jsonl'), lines.join('\n') + '\n', flags)
      const corrections = this.lessons.filter((l) => l.stage === 's2')
      if (corrections.length)
        await writeFile(join(dest, 's2-lessons.json'), JSON.stringify(corrections, null, 2), flags)
      return dest
    } catch (error) {
      await rm(dest, { recursive: true, force: true })
      throw error
    }
  }
  private extend() {
    clearTimeout(this.expire)
    this.expire = setTimeout(() => this.clear(), 30 * 60_000)
    this.expire.unref()
  }
  clear() {
    clearTimeout(this.expire)
    this.pending?.pcm.fill(0)
    this.pending = undefined
    for (const clip of this.clips) clip.pcm.fill(0)
    this.clips = []
    return this.state()
  }
  forgetVoice() {
    this.library.writePersonal('voice', null)
    this.profile = undefined
    return this.state()
  }
  reset() {
    this.library.writePersonal('voice', null)
    this.library.writePersonal('lessons', null)
    this.profile = undefined
    this.lessons = []
    return this.clear()
  }
}
