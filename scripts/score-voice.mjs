// Keep spoken-word and exact spelling scores separate.
const words = (value) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
export function score(clip, text) {
  const expected = words(clip.reference)
  const actual = words(text)
  let row = Array.from({ length: actual.length + 1 }, (_, i) => i)
  for (const word of expected) {
    const next = [row[0] + 1]
    actual.forEach((value, i) =>
      next.push(Math.min(row[i] + Number(word !== value), row[i + 1] + 1, next[i] + 1)),
    )
    row = next
  }
  const errors = row.at(-1)
  return {
    errors,
    words: expected.length,
    wer: Math.round((1000 * errors) / expected.length) / 10,
    ...(clip.identifiers && {
      identifierErrors: clip.identifiers.filter((identifier) => !text.includes(identifier)).length,
      identifiers: clip.identifiers.length,
    }),
  }
}
