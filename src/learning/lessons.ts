import { z } from 'zod'
import { applyDictionary } from '../formatting/dictionary.js'

const stage = z.enum(['s1', 's2'])
const line = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^\p{C}]+$/u)
const lesson = z.strictObject({ id: z.uuid(), stage, before: line, after: line })
export type LessonStage = z.infer<typeof stage>
export type Lesson = z.infer<typeof lesson>

function source({ stage, before }: Pick<Lesson, 'stage' | 'before'>) {
  return stage + '/' + before.replaceAll('’', "'").replace(/\s+/gu, ' ').toLowerCase()
}

const collection = z
  .array(lesson)
  .max(100)
  .refine(
    (items) =>
      new Set(items.map(source)).size === items.length &&
      new Set(items.map((l) => l.id)).size === items.length,
  )

export function readLessons(value: unknown): Lesson[] {
  return collection.safeParse(value).data ?? []
}

/** Create or revise one explicitly approved lesson. Never mine a transcript history. */
export function learnLesson(
  lessons: readonly Lesson[],
  input: Omit<Lesson, 'id'> & { approved: boolean },
): Lesson[] {
  if (input.approved !== true) throw new Error('Review and approve the lesson before saving.')
  const { stage, before, after } = input
  const result = lesson.safeParse({ id: crypto.randomUUID(), stage, before, after })
  if (!result.success || result.data.before === result.data.after)
    throw new Error('Enter two different phrases up to 120 characters each.')
  const next = result.data
  const old = lessons.find((item) => source(item) === source(next))
  if (old) return lessons.map((item) => (item === old ? { ...next, id: old.id } : item))
  if (lessons.length >= 100) throw new Error('Remove a lesson before adding more than 100.')
  return [...lessons, next]
}

/** A wording lesson has an S1 rule and a matching S2 export entry. */
export function removeWording(lessons: readonly Lesson[], id: string, approved: boolean): Lesson[] {
  const selected = lessons.find((item) => item.id === id && item.stage === 's1')
  if (!selected || !approved) throw Error('Select a saved wording lesson to remove.')
  return lessons.filter((item) => source({ ...item, stage: 's1' }) !== source(selected))
}

/** Run once on a cleanup result. Retain the original for undo and reprocessing. */
export function applyLessons(lessons: readonly Lesson[], stage: LessonStage, text: string) {
  const entries = lessons
    .filter((item) => item.stage === stage)
    .map(({ before, after }) => ({ aliases: [before], term: after }))
  return applyDictionary(text, entries, { includeTerms: false })
}
