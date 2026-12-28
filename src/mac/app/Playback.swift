import AppKit
@preconcurrency import AVFoundation

// The output graph never attaches an input node. Queue at most two 2-second
// PCM blocks. Playback of an hour-long meeting has the same buffer budget.
@MainActor final class Playback {
    private let graph = AVAudioEngine()
    private let speaker = AVAudioPlayerNode()
    private let format = AVAudioFormat(standardFormatWithSampleRate:16000,channels:1)!
    private let engine:Engine
    private let id:String
    private var next = 0, queued = 0
    private var loading = false, ended = false
    private let failure:(String)->Void
    private(set) var isPlaying = false
    init(_ service:Engine, id:String, error:@escaping (String)->Void) {
        engine = service
        self.id = id
        failure = error
        graph.attach(speaker)
        graph.connect(speaker,to:graph.mainMixerNode,format:format)
    }
    func play() {
        do {
            try graph.start()
            isPlaying = true
            speaker.play()
            pump()
        } catch { failure(error.localizedDescription) }
    }
    func stop() {
        isPlaying = false
        speaker.stop()
        graph.stop()
    }
    private func pump() {
        guard isPlaying && !loading && queued < 2 && !ended else { return }
        loading = true
        engine.send("audioBlock",["id":id,"slot":next]) { [weak self] value,problem in
            guard let self, self.isPlaying else { return }
            self.loading = false
            let part = object(value)
            guard let data = Data(base64Encoded:part.str("pcm")), data.count > 0, data.count <= 64_000,
                  let block = AVAudioPCMBuffer(pcmFormat:self.format,frameCapacity:AVAudioFrameCount(data.count/2)),
                  let samples = block.floatChannelData?[0] else {
                self.stop()
                self.failure(problem ?? "Couldn’t read this recording.")
                return
            }
            block.frameLength = block.frameCapacity
            data.withUnsafeBytes { bytes in
                for (i,sample) in bytes.bindMemory(to:Int16.self).enumerated() { samples[i] = Float(sample)/32768 }
            }
            self.queued += 1
            self.next += 1
            self.ended = part.flag("last")
            self.speaker.scheduleBuffer(block,completionCallbackType:.dataPlayedBack) { [weak self] _ in
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.isPlaying else { return }
                    self.queued -= 1
                    if self.queued == 0 && self.ended { self.stop() }
                    else { self.pump() }
                }
            }
            self.pump()
        }
    }
}
