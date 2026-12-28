import Foundation
import CoreML
import Darwin

// This worker has no screen, editor, microphone, history or network access path.
// Frames use one request per line on the private stdio pipes, with a bounded
// audio window. A cancelled read/generation can be killed independently.
private struct Utterance: Decodable {
    let id: String
    let language: String?
    let pcm: Data
}

private struct Word: Encodable {
    let text: String
    let startMs: Int
    let endMs: Int
    let confidence: Float?
}

private struct ResultFrame: Encodable {
    let id: String
    var text: String?
    var words: [Word]?
    var error: String?
    var encoderMs: Int?
    var decoderMs: Int?
    var device: String?
    var neuralOps: Int?
}

@main
struct SpeechProcess {
    private static func reply(_ result: ResultFrame) {
        guard var data = try? JSONEncoder().encode(result) else { exit(2) }
        data.append(10)
        FileHandle.standardOutput.write(data)
    }

    private static func plannedNeuralOps(_ directory: URL) async -> Int? {
        guard #available(macOS 15, *) else { return nil }
        let config = MLModelConfiguration()
        config.computeUnits = .cpuAndNeuralEngine
        let url = directory.appendingPathComponent(ModelNames.CohereTranscribe.encoderV3CompiledFile)
        guard let plan = try? await MLComputePlan.load(contentsOf: url, configuration: config),
              case .program(let program) = plan.modelStructure else { return nil }
        var count = 0, cpu = 0, gpu = 0, unknown = 0
        for function in program.functions.values {
            for op in function.block.operations {
                switch plan.deviceUsage(for: op)?.preferred {
                case .neuralEngine?: count += 1
                case .cpu?: cpu += 1
                case .gpu?: gpu += 1
                default: unknown += 1
                }
            }
        }
        if ProcessInfo.processInfo.environment["TESS_ANE_PLAN_DETAIL"] == "1" {
            let line = "Encoder preferred ops: ANE \(count), CPU \(cpu), GPU \(gpu), unassigned \(unknown)\n"
            FileHandle.standardError.write(Data(line.utf8))
        }
        return count
    }

    static func main() async {
        guard CommandLine.arguments.count > 1 else { exit(2) }
        let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
        let available = MLComputeDevice.allComputeDevices.contains {
            if case .neuralEngine = $0 { return true }
            return false
        }
        guard available else {
            reply(ResultFrame(id: "", error: "No Apple Neural Engine available."))
            return
        }
        do {
            // Inspect the plan only during installation. A plan describes
            // preferred scheduling, not a hardware performance counter.
            let counter = CommandLine.arguments.contains("--plan") ? await plannedNeuralOps(directory) : nil
            let models = try await CoherePipeline.loadModels(
                encoderDir: directory, decoderDir: directory, vocabDir: directory,
                model: .transcribe2Nano, decoderVariant: .v5, computeUnits: .cpuAndNeuralEngine,
                wordTimestamps: true, alignmentComputeUnits: .cpuAndGPU
            )
            guard models.alignment != nil else {
                reply(ResultFrame(id: "", error: "The word alignment models are missing."))
                return
            }
            let engine = CoherePipeline()
            reply(ResultFrame(id: "", device: "cpuAndNeuralEngine", neuralOps: counter))
            while let line = readLine() {
                guard line.utf8.count <= 3_100_000,
                      let request = try? JSONDecoder().decode(Utterance.self, from: Data(line.utf8)),
                      !request.id.isEmpty, request.pcm.count % 4 == 0,
                      request.pcm.count <= 35 * 16_000 * 4 else { exit(2) }
                do {
                    let samples = request.pcm.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
                    let language = request.language.flatMap(CohereAsrConfig.Language.init(rawValue:))
                    let result = try await engine.transcribe(
                        audio: samples, models: models, language: language, transcriptMode: .verbatim
                    )
                    if result.cappedWindows != 0 {
                        reply(ResultFrame(id: request.id, error: "Cohere reached a transcription limit."))
                        continue
                    }
                    let words = (result.wordTimings ?? []).enumerated().map { index, word in
                        var confidence: Float?
                        if let tokens = result.tokenTimings, index < tokens.count {
                            let score = tokens[index].confidence
                            if score.isFinite && (0...1).contains(score) { confidence = score }
                        }
                        return Word(text: word.word, startMs: Int((word.startTime * 1000).rounded()),
                                    endMs: Int((word.endTime * 1000).rounded()), confidence: confidence)
                    }
                    reply(ResultFrame(id: request.id, text: result.text, words: words,
                                      encoderMs: Int(result.encoderSeconds * 1000),
                                      decoderMs: Int(result.decoderSeconds * 1000)))
                } catch {
                    reply(ResultFrame(id: request.id, error: "Core ML did not finish this clip."))
                }
            }
        } catch {
            reply(ResultFrame(id: "", error: "Core ML could not load Cohere. " + error.localizedDescription))
        }
    }
}
