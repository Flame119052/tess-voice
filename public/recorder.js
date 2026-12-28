// The AudioContext resamples the device stream to mono 16 kHz. No audio is played back.
class MicrophoneInput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.data = new Float32Array(512)
    this.offset = 0
    this.stopped = false
    this.port.onmessage = () => {
      this.stopped = true
      if (this.offset) this.port.postMessage(this.data.slice(0, this.offset))
      this.port.postMessage(null)
    }
  }
  process(inputs) {
    if (this.stopped) return false
    const input = inputs[0]?.[0]
    if (input) {
      for (let i = 0; i < input.length; i++) {
        this.data[this.offset++] = input[i]
        if (this.offset === this.data.length) {
          this.port.postMessage(this.data, [this.data.buffer])
          this.data = new Float32Array(512)
          this.offset = 0
        }
      }
    }
    return true
  }
}
registerProcessor('microphone-input', MicrophoneInput)
