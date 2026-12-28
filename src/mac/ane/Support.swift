// Small public value types and model names needed by the pinned FluidAudio
// Cohere sources. The rest of the library, including TTS, is not shipped.
import Foundation

// Only CohereAsrConfig.Model.repo needs these names. We load local files.
public enum Repo: Sendable {
    case cohereTranscribeCoreml, cohereTranscribe2NanoCoreml, cohereTranscribe2Coreml
}

public struct WordTiming: Sendable {
    public let word: String
    public let startTime: TimeInterval
    public let endTime: TimeInterval
}

public struct TokenTiming: Sendable {
    public let token: String
    public let tokenId: Int
    public let startTime: TimeInterval
    public let endTime: TimeInterval
    public let confidence: Float
}

// No file logging of model input or output. Errors use the private reply pipe.
struct AppLogger: Sendable {
    let category: String
    func info(_ message: @autoclosure () -> String) {}
    func debug(_ message: @autoclosure () -> String) {}
    func warning(_ message: @autoclosure () -> String) {}
}

enum ModelNames {
    enum CohereTranscribe {
        static let encoderCompiledFile = "cohere_encoder.mlmodelc"
        static let encoderV2CompiledFile = "cohere_encoder_v2.mlmodelc"
        static let encoderV3CompiledFile = "cohere_encoder_v3.mlmodelc"
        static let alignmentHeadCompiledFile = "cohere_alignment_head.mlmodelc"
        static let alignmentTokenizer = "alignment_tokenizer.json"
        static let crossKVCompiledFile = "cohere_cross_kv.mlmodelc"
        static let decoderCacheExternalCompiledFile = "cohere_decoder_cache_external.mlmodelc"
        static let decoderCacheExternalV2CompiledFile = "cohere_decoder_cache_external_v2.mlmodelc"
        static let decoderCacheExternalV3CompiledFile = "cohere_decoder_cache_external_v3.mlmodelc"
        static let decoderCacheExternalV4CompiledFile = "cohere_decoder_cache_external_v4.mlmodelc"
        static let decoderCacheExternalV5CompiledFile = "cohere_decoder_cache_external_v5.mlmodelc"
        static let decoderCacheExternalV5Int8CompiledFile = "cohere_decoder_cache_external_v5_int8.mlmodelc"
    }
}
