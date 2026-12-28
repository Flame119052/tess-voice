// This identifier is reserved for the in-process model and never sent to Ollama.
export const S1_ID = 'local/superwhisper/s1-mini'
export const S1_NAME = 'S1-mini by Superwhisper'
export const S1_MODEL = {
  id: S1_ID,
  name: S1_NAME,
  filename: 's1-mini-q4_k_m.gguf',
  url: 'https://huggingface.co/superwhisper/s1-mini-GGUF/resolve/34add00a48a2e5d24e5a4ee5405a99620a3a240c/s1-mini-q4_k_m.gguf',
  sha256: '3b41ebe2502cbd03e811d5d16b022f5ab551eda58d62597d152f89535003c634',
  size: 484_219_808,
} as const

export function formatterName(id: string) {
  return id === S1_ID ? S1_NAME : id ? 'Ollama · ' + id : 'Built-in formatting'
}
