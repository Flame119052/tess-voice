import AppKit
@preconcurrency import AVFoundation
import Accelerate

private let speechFormat: [String:Any] = [
    AVFormatIDKey: kAudioFormatLinearPCM,
    AVSampleRateKey: 16000,
    AVNumberOfChannelsKey: 1,
    AVLinearPCMBitDepthKey: 32,
    AVLinearPCMIsFloatKey: true,
    AVLinearPCMIsBigEndianKey: false,
    AVLinearPCMIsNonInterleaved: false
]
private func samples(_ buffer: CMSampleBuffer) throws -> Data {
    guard let description = CMSampleBufferGetFormatDescription(buffer),
          let format = CMAudioFormatDescriptionGetStreamBasicDescription(description)?.pointee,
          format.mSampleRate == 16000, format.mChannelsPerFrame == 1, format.mBitsPerChannel == 32,
          format.mFormatID == kAudioFormatLinearPCM, format.mFormatFlags & kAudioFormatFlagIsFloat != 0,
          let block = CMSampleBufferGetDataBuffer(buffer) else {
        throw messageError("Couldn’t convert audio to 16 kHz mono. Try a different microphone or file.")
    }
    let count = CMBlockBufferGetDataLength(block)
    var data = Data(count: count)
    if count > 0 {
        let status = data.withUnsafeMutableBytes { raw in
            CMBlockBufferCopyDataBytes(block, atOffset:0, dataLength:count, destination:raw.baseAddress!)
        }
        guard status == noErr else { throw messageError("An audio frame could not be read.") }
    }
    return data
}

final class Microphone: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    static func devices() -> [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(deviceTypes:[.microphone,.external], mediaType:.audio, position:.unspecified).devices
    }
    private let io = DispatchQueue(label:"tess.voice.microphone", qos:.userInitiated)
    private var session: AVCaptureSession?
    private var macAudio: MeetingAudio?
    private var observers = [NSObjectProtocol]()
    private var activeID: String?
    private var paused = false
    private var buffer = Data()
    private var firstPacket = true
    private var onChunk: ((String,Data,Float)->Void)?
    private var failure: ((String,String)->Void)?
    // Stop can invalidate a pending permission grant or queued device startup
    // immediately. Never hold this lock across any AVFoundation call.
    private let gate = NSLock()
    private var ticket:String?
    private var requested: String? {
        get { gate.withLock { ticket } }
        set { gate.withLock { ticket = newValue } }
    }
    func begin(id:String, device:String, includeMac:Bool = false, audio:@escaping (String,Data,Float)->Void,
               ready:@escaping (String)->Void, error:@escaping (String,String)->Void) {
        requested = id
        func start(_ allowed:Bool) {
            guard self.requested == id else { return }
            if !allowed {
                error(id,"Allow Tess Voice in System Settings → Privacy & Security → Microphone.")
                return
            }
            self.io.async {
                do {
                    guard self.requested == id else { return }
                    let available = device.isEmpty || device == "default" ? AVCaptureDevice.default(for:.audio) :
                        Microphone.devices().first { $0.uniqueID == device }
                    guard let microphone = available else { throw messageError("Microphone unavailable. Choose a connected device in Settings.") }
                    let source = try AVCaptureDeviceInput(device:microphone)
                    let session = AVCaptureSession()
                    let output = AVCaptureAudioDataOutput()
                    output.audioSettings = speechFormat
                    output.setSampleBufferDelegate(self, queue:self.io)
                    guard session.canAddInput(source) else { throw messageError("This microphone is busy or unavailable.") }
                    session.addInput(source)
                    guard session.canAddOutput(output) else { throw messageError("The microphone cannot supply PCM audio.") }
                    session.addOutput(output)
                    self.activeID = id
                    self.paused = false
                    self.firstPacket = true
                    self.onChunk = audio
                    self.failure = error
                    self.session = session
                    if includeMac && self.requested == id {
                        let macAudio = MeetingAudio()
                        self.macAudio = macAudio
                        try macAudio.start()
                    }
                    for (name,object) in [(AVCaptureSession.runtimeErrorNotification, session as AnyObject),
                                          (AVCaptureSession.wasInterruptedNotification, session as AnyObject),
                                          (AVCaptureDevice.wasDisconnectedNotification,microphone as AnyObject)] {
                        self.observers.append(NotificationCenter.default.addObserver(forName:name, object:object, queue:nil) { [weak self] _ in
                            self?.io.async { [weak self] in self?.lost(id) }
                        })
                    }
                    guard self.requested == id else { self.shutdown(); return }
                    session.startRunning()
                    guard self.requested == id else { self.shutdown(); return }
                    guard session.isRunning else { self.lost(id); return }
                    self.macAudio?.enable()
                    DispatchQueue.main.async { if self.requested == id { ready(microphone.localizedName) } }
                } catch let problem {
                    if self.activeID == id { self.shutdown() }
                    DispatchQueue.main.async { error(id,problem.localizedDescription) }
                }
            }
        }
        switch AVCaptureDevice.authorizationStatus(for:.audio) {
        case .authorized: start(true)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for:.audio) { granted in DispatchQueue.main.async { start(granted) } }
        default: start(false)
        }
    }
    private func lost(_ id:String,_ message:String = "Microphone disconnected or interrupted. This recording is incomplete.") {
        guard activeID == id, let failure else { return }
        shutdown()
        DispatchQueue.main.async { failure(id,message) }
    }
    private func flush() {
        guard let id = activeID, let onChunk, !buffer.isEmpty else { return }
        let block = buffer
        buffer = Data()
        firstPacket = false
        var level: Float = 0
        block.withUnsafeBytes { bytes in
            let values = bytes.bindMemory(to:Float.self)
            vDSP_rmsqv(values.baseAddress!, 1, &level, vDSP_Length(values.count))
        }
        let meter = min(1,sqrt(level*4))
        DispatchQueue.main.async { onChunk(id,block,meter) }
    }
    func captureOutput(_ output:AVCaptureOutput, didOutput sample:CMSampleBuffer, from connection:AVCaptureConnection) {
        guard !paused, let id = activeID, requested == id else { return }
        do {
            var data = try samples(sample)
            try macAudio?.mix(&data)
            buffer.append(data)
            // Give the meter a real first sample after 20 ms, then use
            // normal 64 ms packets to keep sustained IPC overhead low.
            if buffer.count >= (firstPacket ? 1280 : 4096) { flush() }
        } catch { lost(id,error.localizedDescription) }
    }
    private func stopInputs(discard:Bool) {
        session?.stopRunning()
        guard let macAudio else { if !discard { flush() }; return }
        guard macAudio.pause() else {
            if let id = activeID { lost(id,MeetingAudio.help) }
            return
        }
        if !discard {
            do {
                try macAudio.drain { tail in
                    buffer.append(tail)
                    if buffer.count >= 4096 { flush() }
                }
                flush()
            } catch {
                if let id = activeID { lost(id,error.localizedDescription) }
            }
        }
    }
    func setPaused(_ value:Bool) {
        io.async {
            guard let session = self.session, let id = self.activeID, self.requested == id else { return }
            self.paused = value
            if value { self.stopInputs(discard:false) }
            else {
                do {
                    self.firstPacket = true
                    try self.macAudio?.resume()
                    guard self.requested == id else { self.shutdown(); return }
                    session.startRunning()
                    guard session.isRunning else { self.lost(id); return }
                    self.macAudio?.enable()
                } catch { self.lost(id,error.localizedDescription) }
            }
        }
    }
    func stop(discard: Bool, drained:(()->Void)? = nil, done:@escaping ()->Void = {}) {
        requested = nil
        io.async {
            // Capture callbacks, the final flush and stop all share this
            // queue. The gate is closed and the main queue receives every
            // remaining packet before the drain notification. The tap needs
            // its own tail after pause, so meetings use the ordinary path.
            if !discard, self.macAudio == nil, let drained {
                self.flush()
                DispatchQueue.main.async(execute:drained)
            }
            if !self.paused { self.stopInputs(discard:discard) }
            self.shutdown()
            DispatchQueue.main.async(execute:done)
        }
    }
    private func shutdown() {
        activeID = nil
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers.removeAll()
        if session?.isRunning == true { session?.stopRunning() }
        session = nil
        macAudio?.close()
        macAudio = nil
        buffer = Data()
        onChunk = nil
        failure = nil
    }
}

// One decoded chunk at a time. Backpressure comes from the recognizer. Reading
// an hour-long file never creates an hour-long Float array.
// The serial io queue owns the reader, output and all mutable state.
final class FileAudio: @unchecked Sendable {
    let source: URL
    private let io = DispatchQueue(label:"tess.voice.file", qos:.utility)
    private var reader: AVAssetReader?
    private var output: AVAssetReaderTrackOutput?
    private var stopped = false
    private var duration = 0.0
    private var read = 0
    init(_ url: URL) { source = url }
    func prepare(_ done:@escaping (String?)->Void) {
        let asset = AVURLAsset(url:source)
        Task {
            do {
                guard let track = try await asset.loadTracks(withMediaType:.audio).first else {
                    throw messageError("This file has no audio track.")
                }
                let length = try await asset.load(.duration).seconds
                guard length.isFinite, length > 0, length <= 3600 else { throw messageError("Choose a recording up to one hour.") }
                io.async {
                    guard !self.stopped else { return }
                    do {
                        let reader = try AVAssetReader(asset:asset)
                        let output = AVAssetReaderTrackOutput(track:track, outputSettings:speechFormat)
                        output.alwaysCopiesSampleData = false
                        guard reader.canAdd(output) else { throw messageError("Unsupported audio format.") }
                        reader.add(output)
                        self.duration = length
                        self.reader = reader
                        self.output = output
                        let problem = reader.startReading() ? nil : "Couldn’t open this audio file."
                        DispatchQueue.main.async { done(problem) }
                    } catch { DispatchQueue.main.async { done(error.localizedDescription) } }
                }
            } catch { DispatchQueue.main.async { done(error.localizedDescription) } }
        }
    }
    func next(_ done:@escaping (Data?,Double,String?)->Void) {
        io.async {
            guard !self.stopped, let reader = self.reader, let output = self.output else { return }
            autoreleasepool {
                do {
                    var chunk = Data()
                    while chunk.count < 64_000, let frame = output.copyNextSampleBuffer() {
                        chunk.append(try samples(frame))
                    }
                    if reader.status == .failed { throw reader.error ?? messageError("Audio decoding stopped.") }
                    self.read += chunk.count
                    let progress = min(1,Double(self.read)/64000/self.duration)
                    let audio = chunk.isEmpty ? nil : chunk
                    DispatchQueue.main.async { done(audio,progress,nil) }
                } catch { DispatchQueue.main.async { done(nil,0,error.localizedDescription) } }
            }
        }
    }
    func cancel() { io.async { self.stopped = true; self.reader?.cancelReading(); self.reader = nil; self.output = nil } }
}
