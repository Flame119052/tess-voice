#pragma once
#include <stdint.h>
#include <stdbool.h>

// One producer on the HAL callback, one consumer on the microphone queue.
typedef struct TVMix TVMix;
TVMix *TVMixNew(double rate);
void TVMixFree(TVMix *mix);
void TVMixEnable(TVMix *mix, bool enable);
void TVMixReset(TVMix *mix);
bool TVMixWrite(TVMix *mix, const float *samples, uint32_t count);
// Mix into a 16 kHz microphone block. A negative count signals an input fault.
int32_t TVMixRead(TVMix *mix, float *microphone, uint32_t count, bool drain);

#ifdef __APPLE__
#include <CoreAudio/CoreAudio.h>
OSStatus TVMixAttach(TVMix *mix, AudioDeviceID device, AudioDeviceIOProcID *io);
#endif
