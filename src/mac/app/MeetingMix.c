#include "MeetingMix.h"
#include <math.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

// The audio callback never allocates, waits on the recognizer, or enters Swift.
// A little over a second at 48 kHz bounds the unconsumed microphone-relative audio.
enum { CAPACITY = 65536, MASK = CAPACITY - 1, TAPS = 48, PHASES = 64 };
struct TVMix {
    _Atomic uint64_t written, consumed;
    _Atomic bool enabled, fault;
    uint64_t lastWrite;
    uint32_t missing;
    bool started;
    double step, phase;
    float kernel[PHASES][TAPS];
    float ring[CAPACITY];
};

TVMix *TVMixNew(double rate) {
    if (!isfinite(rate) || rate < 8000 || rate > 192000) return NULL;
    TVMix *m = calloc(1, sizeof(*m));
    if (!m) return NULL;
    atomic_init(&m->written, 0);
    atomic_init(&m->consumed, 0);
    atomic_init(&m->enabled, false);
    atomic_init(&m->fault, false);
    m->step = rate / 16000;
    // Normalized, fractional-delay low-pass filter. Prepare once, off the
    // audio thread. Decimation without filtering aliases high notes into speech.
    const double pi = acos(-1), cutoff = 0.45 * fmin(1.0, 1.0 / m->step);
    for (int p = 0; p < PHASES; ++p) {
        double sum = 0;
        for (int i = 0; i < TAPS; ++i) {
            double x = i - (TAPS / 2 - 1) - (double)p / PHASES;
            double window = 0.5 - 0.5 * cos(2 * pi * i / (TAPS - 1));
            double value = x == 0 ? 2 * cutoff : sin(2 * pi * cutoff * x) / (pi * x);
            m->kernel[p][i] = (float)(value * window);
            sum += m->kernel[p][i];
        }
        for (int i = 0; i < TAPS; ++i) m->kernel[p][i] /= (float)sum;
    }
    return m;
}

void TVMixFree(TVMix *m) {
    if (!m) return;
    volatile float *samples = m->ring;
    for (int i = 0; i < CAPACITY; ++i) samples[i] = 0;
    free(m);
}

// The producer must have stopped before a reset.
void TVMixReset(TVMix *m) {
    atomic_store(&m->enabled, false);
    atomic_store(&m->written, 0);
    atomic_store(&m->consumed, 0);
    atomic_store(&m->fault, false);
    m->lastWrite = m->missing = 0;
    m->phase = 0;
    m->started = false;
    memset(m->ring, 0, sizeof(m->ring));
}

// Ignore audio until both devices have finished starting.
void TVMixEnable(TVMix *m, bool enable) {
    atomic_store_explicit(&m->enabled, enable, memory_order_release);
}

bool TVMixWrite(TVMix *m, const float *samples, uint32_t count) {
    if (!atomic_load_explicit(&m->enabled, memory_order_acquire)) return true;
    const uint64_t w = atomic_load_explicit(&m->written, memory_order_relaxed);
    const uint64_t r = atomic_load_explicit(&m->consumed, memory_order_acquire);
    if (!samples || count > CAPACITY - (w - r)) {
        atomic_store(&m->fault, true);
        return false;
    }
    size_t first = CAPACITY - (w & MASK);
    if (first > count) first = count;
    memcpy(m->ring + (w & MASK), samples, first * sizeof(float));
    if (first < count) memcpy(m->ring, samples + first, (count - first) * sizeof(float));
    atomic_store_explicit(&m->written, w + count, memory_order_release);
    return true;
}

int32_t TVMixRead(TVMix *m, float *mic, uint32_t count, bool drain) {
    if (atomic_load(&m->fault)) return -1;
    const uint64_t w = atomic_load_explicit(&m->written, memory_order_acquire);
    uint64_t r = atomic_load_explicit(&m->consumed, memory_order_relaxed);
    if (!drain) {
        m->missing = w == m->lastWrite ? m->missing + count : 0;
        if (m->missing > 32000) return -1;
        m->lastWrite = w;
        if (!m->started && w - r < 0.032 * m->step * 16000 + TAPS) return 0;
    }
    m->started = true;
    // The microphone and output clock may drift slightly on a long call.
    // Correct only an excess queue above 80 ms, without discarding words.
    double step = m->step;
    if (!drain && (w - r) > 0.080 * m->step * 16000 + count * m->step) step *= 1.002;
    uint32_t produced = 0;
    while (produced < count && w - r >= TAPS) {
        const float *coeff = m->kernel[(unsigned)(m->phase * PHASES)];
        float other = 0;
        for (int i = 0; i < TAPS; ++i) other += m->ring[(r + i) & MASK] * coeff[i];
        if (!isfinite(other)) return -1;
        float value = mic[produced] + other;
        // A soft knee preserves quiet speech when only one person is talking.
        if (fabsf(value) > 0.85f) {
            float excess = fabsf(value) - 0.85f;
            value = copysignf(0.85f + 0.15f * excess / (0.15f + excess), value);
        }
        mic[produced++] = value;
        m->phase += step;
        unsigned advance = (unsigned)m->phase;
        r += advance;
        m->phase -= advance;
    }
    atomic_store_explicit(&m->consumed, r, memory_order_release);
    return (int32_t)produced;
}

#ifdef __APPLE__
static OSStatus capture(AudioDeviceID device, const AudioTimeStamp *now,
                        const AudioBufferList *in, const AudioTimeStamp *inputTime,
                        AudioBufferList *output, const AudioTimeStamp *outputTime, void *client) {
    (void)device; (void)now; (void)inputTime; (void)output; (void)outputTime;
    TVMix *mix = client;
    if (!in || !in->mNumberBuffers) return noErr;
    const AudioBuffer *mono = in->mBuffers;
    if (!mono->mData || !mono->mDataByteSize) return noErr;
    if (in->mNumberBuffers != 1 || mono->mNumberChannels != 1 || mono->mDataByteSize % sizeof(float))
        atomic_store(&mix->fault, true);
    else TVMixWrite(mix, mono->mData, mono->mDataByteSize / sizeof(float));
    return noErr;
}
OSStatus TVMixAttach(TVMix *mix, AudioDeviceID device, AudioDeviceIOProcID *io) {
    return AudioDeviceCreateIOProcID(device, capture, mix, io);
}
#endif
