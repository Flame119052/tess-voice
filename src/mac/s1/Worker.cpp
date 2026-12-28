// Single-model helper. One thread, private pipes and a bounded context.
// An utterance can be cancelled by terminating this process at any time.
#include "ggml-backend.h"
#include "llama.h"

#include <algorithm>
#include <arpa/inet.h>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

using Tokens = std::vector<llama_token>;
using Context = std::unique_ptr<llama_context, decltype(&llama_free)>;

static constexpr uint32_t split_passage = UINT32_MAX;
static constexpr uint32_t incomplete = UINT32_MAX - 1;
static constexpr int max_context = 2048;
static constexpr int batch = 128;

static bool read_field(std::string &text, uint32_t limit) {
    uint32_t n = 0;
    if (std::fread(&n, sizeof(n), 1, stdin) != 1) return false;
    n = ntohl(n);
    if (!n || n > limit) return false;
    text.resize(n);
    return std::fread(text.data(), 1, n, stdin) == n;
}

static bool reply(uint32_t size, const char *text = nullptr) {
    uint32_t n = htonl(size);
    return std::fwrite(&n, sizeof(n), 1, stdout) == 1 &&
           (!text || std::fwrite(text, 1, size, stdout) == size) &&
           std::fflush(stdout) == 0;
}

static Tokens tokenize(const llama_vocab *vocab, const std::string &text, bool special) {
    Tokens ids(text.size() + 16);
    const int n = llama_tokenize(vocab, text.data(), int(text.size()), ids.data(),
                                 int(ids.size()), false, special);
    if (n <= 0) return {};
    ids.resize(n);
    return ids;
}

static Context make_context(llama_model *model, int size) {
    auto params = llama_context_default_params();
    params.n_ctx = size;
    params.n_batch = params.n_ubatch = batch;
    params.n_threads = params.n_threads_batch = 1;
    params.flash_attn_type = LLAMA_FLASH_ATTN_TYPE_ENABLED;
    params.type_k = params.type_v = GGML_TYPE_F16;
    return Context(llama_init_from_model(model, params), llama_free);
}

static bool generate(llama_context *ctx, const llama_vocab *vocab, Tokens &prompt, int limit) {
    auto memory = llama_get_memory(ctx);
    llama_memory_clear(memory, true);
    for (size_t pos = 0; pos < prompt.size(); pos += batch) {
        const int n = std::min(int(prompt.size() - pos), batch);
        if (llama_decode(ctx, llama_batch_get_one(prompt.data() + pos, n)) != 0) return false;
    }
    std::unique_ptr<llama_sampler, decltype(&llama_sampler_free)>
        sampler(llama_sampler_init_greedy(), llama_sampler_free);
    if (!sampler) return false;
    Tokens generated;
    for (int i = 0; i < limit; ++i) {
        auto id = llama_sampler_sample(sampler.get(), ctx, -1);
        if (id < 0) return false;
        if (llama_vocab_is_eog(vocab, id)) {
            llama_memory_clear(memory, true);
            std::string output(65536, '\0');
            int n = generated.empty() ? 0 :
                llama_detokenize(vocab, generated.data(), int(generated.size()), output.data(),
                                 int(output.size()), true, false);
            return n >= 0 && reply(uint32_t(n), output.data());
        }
        generated.push_back(id);
        if (llama_decode(ctx, llama_batch_get_one(&id, 1)) != 0) return false;
    }
    // Keep an incomplete generation distinct from a helper crash.
    llama_memory_clear(memory, true);
    return reply(incomplete);
}

static int serve(llama_model *model, int base) {
    const auto *vocab = llama_model_get_vocab(model);
    auto context = make_context(model, base);
    if (!vocab || !context || !reply(0)) return 1;
    std::string prefix, text, suffix;
    while (read_field(prefix, 4096)) {
        if (!read_field(text, 16384) || !read_field(suffix, 4096)) return 1;
        auto prompt = tokenize(vocab, prefix, true);
        auto input = tokenize(vocab, text, false);
        auto ending = tokenize(vocab, suffix, true);
        if (prompt.empty() || input.empty() || ending.empty()) return 1;
        int limit = int(input.size()) * 2 + 96;
        int needed = int(prompt.size() + input.size() + ending.size()) + limit + 1;
        if (input.size() > 600 || needed > max_context) {
            if (!reply(split_passage)) return 1;
            continue;
        }
        prompt.insert(prompt.end(), input.begin(), input.end());
        prompt.insert(prompt.end(), ending.begin(), ending.end());
        int capacity = std::max(base, ((needed + 255) / 256) * 256);
        if (!context || int(llama_n_ctx(context.get())) != capacity) {
            context.reset();
            context = make_context(model, capacity);
        }
        if (!context || !generate(context.get(), vocab, prompt, limit)) return 1;
        if (capacity > base) context.reset();
    }
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 5) return 64;
    const bool metal = !std::strcmp(argv[3], "metal");
    if (!metal && std::strcmp(argv[3], "cpu")) return 64;
    const int base = std::atoi(argv[4]);
    if (base != 256 && base != 512) return 64;
    llama_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
    if (metal) setenv("GGML_METAL_NO_RESIDENCY", "1", 0);
    ggml_backend_load_all_from_path(argv[1]);
    llama_backend_init();
    if (metal && !llama_supports_gpu_offload()) return 69;
    auto params = llama_model_default_params();
    params.n_gpu_layers = metal ? -1 : 0;
    params.load_mode = LLAMA_LOAD_MODE_MMAP;
    params.lazy_mode = LLAMA_LAZY_MODE_OFF;
    // Keep the backend's normal tensor layout. Disabling CPU repacking
    // changed punctuation on a reference email.
    auto *model = llama_model_load_from_file(argv[2], params);
    if (!model) return 66;
    int rc = serve(model, base);
    llama_model_free(model);
    llama_backend_free();
    return rc;
}
