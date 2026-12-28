import Foundation
import Darwin

typealias Fields = [String: Any]
typealias Reply = (Any?, String?) -> Void
extension Dictionary where Key == String, Value == Any {
    func str(_ key: String, _ fallback: String = "") -> String { self[key] as? String ?? fallback }
    func flag(_ key: String) -> Bool { self[key] as? Bool ?? false }
    func number(_ key: String) -> Int { (self[key] as? NSNumber)?.intValue ?? 0 }
    func decimal(_ key: String) -> Double { (self[key] as? NSNumber)?.doubleValue ?? 0 }
    func fields(_ key: String) -> Fields { self[key] as? Fields ?? [:] }
    func rows(_ key: String) -> [Fields] { self[key] as? [Fields] ?? [] }
}
func object(_ value: Any?) -> Fields { value as? Fields ?? [:] }
func messageError(_ message: String) -> NSError {
    NSError(domain: "tess-voice", code: 1, userInfo: [NSLocalizedDescriptionKey:message])
}

// Only the app and its child own these pipes. All command handling and UI
// callbacks are serialized on the main queue. A full input pipe cannot block
// the microphone queue, the shortcut, or Escape.
final class Engine {
    let process = Process()
    private let input = Pipe(), output = Pipe()
    private let writes = DispatchQueue(label: "tess.voice.input", qos: .userInitiated)
    private var serial = 0
    private var waiting = [Int: Reply]()
    private var stopped = false
    private var queued = 0
    private var pressure: DispatchSourceMemoryPressure?
    var onEvent: (Fields)->Void = { _ in }
    var onError: (String)->Void = { _ in }
    static var profile: URL {
        let home = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let previous = home.appendingPathComponent("Superwhisper Local", isDirectory: true)
        let current = home.appendingPathComponent("tess-voice", isDirectory: true)
        // Keep the existing library and the only copy of each model in place.
        if FileManager.default.fileExists(atPath: previous.appendingPathComponent("library.sqlite").path)
            && !FileManager.default.fileExists(atPath: current.appendingPathComponent("library.sqlite").path) {
            return previous
        }
        return current
    }
    func start(root: URL, profile: URL, testing:Bool = false) {
        signal(SIGPIPE, SIG_IGN)
        process.executableURL = root.deletingLastPathComponent().appendingPathComponent("Helpers/tess-engine")
        process.arguments = ["--no-warnings", "--max-semi-space-size=4", root.appendingPathComponent("dist/src/main/mac-service.js").path, profile.path]
        // A self-test may open the final installed weights read-only to prime
        // device caches at the real path. Its library must always be fresh.
        if testing, let n = CommandLine.arguments.firstIndex(of:"--models-at"),
           CommandLine.arguments.indices.contains(n+1) {
            process.arguments?.append(CommandLine.arguments[n+1])
        }
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.currentDirectoryURL = root
        process.qualityOfService = .userInitiated
        var env = ProcessInfo.processInfo.environment
        for key in ["NODE_OPTIONS","ELECTRON_RUN_AS_NODE","NODE_PATH","NODE_EXTRA_CA_CERTS","NODE_DEBUG","TRANSCRIBE_BACKENDS"] { env[key] = nil }
        env["NODE_LLAMA_CPP_SKIP_DOWNLOAD"] = "true"
        env["OMP_NUM_THREADS"] = "1"
        process.environment = env
        let pipe = output.fileHandleForReading
        writes.async { [weak self,process] in
            do { try process.run() }
            catch {
                DispatchQueue.main.async { [weak self] in self?.failed(error.localizedDescription) }
                return
            }
            self?.readPackets(pipe)
        }
        let source = DispatchSource.makeMemoryPressureSource(eventMask:[.warning,.critical,.normal], queue:.main)
        source.setEventHandler { [weak self] in
            guard let self, let pressure = self.pressure else { return }
            self.send("memory", ["pressure": !pressure.data.contains(.normal)])
            if !pressure.data.contains(.normal) { self.onEvent(["type":"memory"]) }
        }
        pressure = source
        source.resume()
    }
    private func readPackets(_ pipe:FileHandle) {
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            var buffer = Data()
            while true {
                let more = pipe.availableData
                if more.isEmpty { break }
                buffer.append(more)
                while let newline = buffer.firstIndex(of: 10) {
                    let packet = try? JSONSerialization.jsonObject(with: buffer[..<newline]) as? Fields
                    buffer.removeSubrange(...newline)
                    if let packet { DispatchQueue.main.async { [weak self] in self?.receive(packet) } }
                }
            }
            DispatchQueue.main.async { [weak self] in self?.failed() }
        }
    }
    private func receive(_ packet: Fields) {
        guard !stopped else { return }
        if let event = packet["event"] as? Fields { onEvent(event); return }
        waiting.removeValue(forKey: packet.number("requestId"))?(packet["result"], packet["error"] as? String)
    }
    private func failed(_ reason:String? = nil) {
        guard !stopped else { return }
        let handlers = Array(waiting.values)
        close()
        let detail = reason ?? "The local speech service stopped. Reopen Tess Voice to reconnect."
        handlers.forEach { $0(nil,detail) }
        onError(detail)
    }
    func send(_ op: String, _ body: Fields = [:], reply: Reply? = nil) {
        guard !stopped else { reply?(nil,"The speech service is closed."); return }
        var packet: Fields = ["op":op,"body":body]
        if let reply {
            serial += 1
            waiting[serial] = reply
            packet["requestId"] = serial
        }
        enqueue(packet)
    }
    private func enqueue(_ packet: Fields, audio:Data? = nil) {
        let stream = input.fileHandleForWriting
        writes.async { [weak self,process] in
            guard process.isRunning else { return }
            do {
                var message = packet
                if let audio {
                    var body = packet.fields("body")
                    body["pcm"] = audio.base64EncodedString()
                    message["body"] = body
                }
                var data = try JSONSerialization.data(withJSONObject:message,options:[.withoutEscapingSlashes])
                data.append(10)
                try stream.write(contentsOf:data)
                if audio != nil { DispatchQueue.main.async { [weak self] in self?.queued -= 1 } }
            } catch { DispatchQueue.main.async { [weak self] in self?.failed() } }
        }
    }
    func audio(_ data: Data, id: String) -> Bool {
        guard !stopped, queued < 160 else { return false }
        queued += 1
        // Encode mic packets on the same ordered writer as begin/finish.
        // Key-up, Escape and the sound meter never wait for serialization.
        enqueue(["op":"feed","body":["id":id]], audio:data)
        return true
    }
    func close() {
        guard !stopped else { return }
        stopped = true
        pressure?.cancel()
        waiting.removeAll()
        let stream = input.fileHandleForWriting
        writes.async { [process] in
            try? stream.close()
            if process.isRunning { process.terminate() }
        }
    }
}
