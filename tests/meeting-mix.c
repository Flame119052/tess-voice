// Standalone generated-signal checks. No Core Audio tap, device or permissions.
#include "../src/mac/app/MeetingMix.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>
#include <string.h>

static void check(double rate, double hz, double low, double high) {
    TVMix *mix = TVMixNew(rate);
    assert(mix);
    float input[1920], mic[160];
    int n = (int)(rate / 100);
    assert(n <= 1920);
    double sum = 0;
    int total = 0;
    TVMixEnable(mix, true);
    for (int block = 0; block < 500; ++block) {
        for (int i = 0; i < n; ++i)
            input[i] = (float)(0.4 * sin(2 * acos(-1) * hz * (block * n + i) / rate));
        assert(TVMixWrite(mix, input, (uint32_t)n));
        memset(mic, 0, sizeof(mic));
        const int valid = TVMixRead(mix, mic, 160, false);
        assert(valid >= 0);
        total += valid;
        for (int i = 0; i < valid; ++i) sum += mic[i] * mic[i];
    }
    TVMixEnable(mix, false);
    int extra;
    do {
        memset(mic, 0, sizeof(mic));
        extra = TVMixRead(mix, mic, 160, true);
        assert(extra >= 0);
        total += extra;
        for (int i = 0; i < extra; ++i) sum += mic[i] * mic[i];
    } while (extra);
    assert(total > 79900 && total <= 80000);
    double rms = sqrt(sum / total);
    assert(rms >= low && rms <= high);
    TVMixFree(mix);
}

int main(void) {
    assert(!TVMixNew(0) && !TVMixNew(NAN) && !TVMixNew(1e8));
    check(44100, 900, 0.27, 0.29);
    check(48000, 1000, 0.27, 0.29);
    check(16000, 1000, 0.27, 0.29);
    check(96000, 1000, 0.27, 0.29);
    check(48000, 15000, 0, 0.002);
    TVMix *mix = TVMixNew(48000);
    assert(mix);
    float a[2048], mic[512];
    for (int i = 0; i < 2048; ++i) a[i] = 0.7f;
    for (int i = 0; i < 512; ++i) mic[i] = 0.8f;
    assert(TVMixWrite(mix, a, 2048));
    assert(TVMixRead(mix, mic, 512, false) == 0 && mic[0] == 0.8f);
    TVMixEnable(mix, true);
    assert(TVMixWrite(mix, a, 2048));
    assert(TVMixRead(mix, mic, 512, false) == 512);
    for (int i = 0; i < 512; ++i) assert(mic[i] < 1 && mic[i] > 0.9f);
    TVMixReset(mix);
    assert(TVMixRead(mix, mic, 512, true) == 0);
    TVMixEnable(mix, true);
    for (int i = 0; i < 32; ++i) assert(TVMixWrite(mix, a, 2048));
    assert(!TVMixWrite(mix, a, 1));
    assert(TVMixRead(mix, mic, 1, false) < 0);
    TVMixReset(mix);
    TVMixEnable(mix, true);
    a[35] = NAN;
    assert(TVMixWrite(mix, a, 2048));
    assert(TVMixRead(mix, mic, 512, false) < 0);
    TVMixFree(mix);
    puts("Meeting mixer passed. Four source rates, anti-aliasing, clipping, reset, invalid audio and overflow.");
}
