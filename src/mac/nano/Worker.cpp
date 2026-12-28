// Private, sequential Cohere Nano worker for transcribe.cpp 0.6.0.
// The host retains the utterance queue, cancellation and all preview logic.
// Only little-endian 16 kHz Float32 and length-prefixed UTF-8 cross the pipes.
#include "transcribe.h"

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <type_traits>
#include <cstdio>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

using Model = std::unique_ptr<transcribe_model, decltype(&transcribe_model_free)>;
using Session = std::unique_ptr<transcribe_session, decltype(&transcribe_session_free)>;
constexpr uint32_t max_frame = 4 * 1024 * 1024;
static_assert(sizeof(float) == 4 && __BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__);

static bool read_string(std::string &value, size_t max_len) {
    uint32_t n;
    if (std::fread(&n, 4, 1, stdin) != 1 || n > max_len) return false;
    value.resize(n);
    return std::fread(value.data(), 1, n, stdin) == n && value.find('\0') == value.npos;
}

// Lengths delimit arbitrary UTF-8 token fragments, including partial code points.
// Writing a complete response in one pass avoids a pipe round trip per word.
class Frame {
    std::string buf;
public:
    void number(uint32_t n) { buf.append(reinterpret_cast<const char *>(&n), 4); }
    void string(const char *s) {
        size_t n = s ? std::strlen(s) : 0;
        if (n > max_frame) std::exit(75);
        number(uint32_t(n));
        if (n) buf.append(s, n);
    }
    template<typename Item>
    bool items(transcribe_session *s, int count,
               void (*init)(Item *), transcribe_status (*get)(const transcribe_session *, int, Item *)) {
        if (count < 0 || count > 32768) return false;
        number(count);
        for (int i = 0; i < count; ++i) {
            Item entry;
            init(&entry);
            if (get(s, i, &entry) != TRANSCRIBE_OK) return false;
            string(entry.text);
            number(uint32_t(entry.t0_ms));
            number(uint32_t(entry.t1_ms));
            if constexpr (std::is_same_v<Item, transcribe_token>) {
                buf.append(reinterpret_cast<const char *>(&entry.p), 4);
            }
            if (buf.size() > max_frame) return false;
        }
        return true;
    }
    bool write() const {
        uint32_t n = uint32_t(buf.size());
        return buf.size() <= max_frame && std::fwrite(&n, 4, 1, stdout) == 1 &&
               std::fwrite(buf.data(), 1, n, stdout) == n && std::fflush(stdout) == 0;
    }
};

static bool result(transcribe_session *s) {
    Frame out;
    out.number(transcribe_returned_timestamp_kind(s));
    out.number(transcribe_was_aborted(s));
    out.number(transcribe_was_truncated(s));
    out.string(transcribe_detected_language(s));
    out.string(transcribe_full_text(s));
    return out.items(s, transcribe_n_segments(s), transcribe_segment_init, transcribe_get_segment) &&
           out.items(s, transcribe_n_words(s), transcribe_word_init, transcribe_get_word) &&
           out.items(s, transcribe_n_tokens(s), transcribe_token_init, transcribe_get_token) &&
           out.write();
}

static int serve(transcribe_model *model) {
    transcribe_capabilities caps;
    transcribe_capabilities_init(&caps);
    if (transcribe_model_get_capabilities(model, &caps) != TRANSCRIBE_OK ||
        caps.max_timestamp_kind != TRANSCRIBE_TIMESTAMPS_WORD || caps.supports_streaming ||
        caps.n_languages < 1 || caps.n_languages > 256) return 65;
    const bool vocab = transcribe_model_supports(model, TRANSCRIBE_FEATURE_VOCABULARY);
    Frame ready;
    ready.number(vocab);
    ready.number(caps.n_languages);
    for (int i = 0; i < caps.n_languages; ++i) ready.string(caps.languages[i]);
    if (!ready.write()) return 74;

    Session session(nullptr, transcribe_session_free);
    uint32_t header[4];
    while (std::fread(header, sizeof(header), 1, stdin) == 1) {
        const auto [count, threads, first, n_vocab] = header;
        if (!count || count > 24 * 16000 || !threads || threads > 4 || first > 1 ||
            n_vocab > (vocab ? 100u : 0u)) return 65;
        std::string language;
        if (!read_string(language, 64)) return 65;
        std::vector<std::string> terms(n_vocab);
        std::vector<const char *> pointers;
        for (auto &term : terms) {
            if (!read_string(term, 400)) return 65;
            pointers.push_back(term.c_str());
        }
        std::vector<float> audio(count);
        if (std::fread(audio.data(), sizeof(float), count, stdin) != count) return 74;
        if (first) {
            session.reset();
            transcribe_session_params init;
            transcribe_session_params_init(&init);
            init.n_threads = int(threads);
            transcribe_session *created = nullptr;
            if (transcribe_session_init(model, &init, &created) != TRANSCRIBE_OK) return 70;
            session.reset(created);
        }
        if (!session) return 65;
        transcribe_run_params opts;
        transcribe_run_params_init(&opts);
        opts.timestamps = TRANSCRIBE_TIMESTAMPS_WORD;
        if (!language.empty()) opts.language = language.c_str();
        if (n_vocab) {
            opts.vocabulary = pointers.data();
            opts.n_vocabulary = int(n_vocab);
        }
        const auto status = transcribe_run(session.get(), audio.data(), int(count), &opts);
        std::fill(audio.begin(), audio.end(), 0.0f);
        if (status != TRANSCRIBE_OK) {
            // Short speculative passes can legitimately fail. The caller
            // decides whether to retry with more audio or show an error.
            Frame failure;
            failure.number(UINT32_MAX);
            failure.string(transcribe_status_string(status));
            if (!failure.write()) return 74;
        } else if (!result(session.get())) return 74;
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 4) return 64;
    transcribe_model_load_params load;
    transcribe_model_load_params_init(&load);
    if (!std::strcmp(argv[3], "cpu")) load.backend = TRANSCRIBE_BACKEND_CPU;
    else if (!std::strcmp(argv[3], "metal")) load.backend = TRANSCRIBE_BACKEND_METAL;
    else if (!std::strcmp(argv[3], "cpu_accel")) load.backend = TRANSCRIBE_BACKEND_CPU_ACCEL;
    else if (std::strcmp(argv[3], "auto")) return 64;
    transcribe_backend_init_params init;
    transcribe_backend_init_params_init(&init);
    init.artifact_dir = argv[1];
    if (load.backend == TRANSCRIBE_BACKEND_CPU) init.allowed_backends = TRANSCRIBE_BACKEND_MASK_CPU;
    if (transcribe_init_backends_ex(&init) != TRANSCRIBE_OK) return 69;
    transcribe_model *model = nullptr;
    if (transcribe_model_load_file(argv[2], &load, &model) != TRANSCRIBE_OK || !model) return 66;
    Model owned(model, transcribe_model_free);
    return serve(owned.get());
}
