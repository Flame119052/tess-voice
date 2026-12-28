#pragma once
#include <stdbool.h>
#include <stdint.h>

// Shift by itself never starts recording or draws. A drag belongs to the pen
// from its press through mouse-up, even if Shift comes up before the button.
typedef struct {
  bool dragging;
  bool drawing;
} PenGesture;
enum { PenPass = 0, PenConsume = 1, PenBegin = 2, PenContinue = 4, PenFinish = 8 };
enum { PenDown, PenDrag, PenUp };
enum { PenShift = 1u << 17, PenModifiers = 0x9e0000 };

static inline unsigned penRelease(PenGesture *pen) {
  if (!pen->drawing) return PenPass;
  pen->drawing = false;
  return PenFinish;
}

static inline unsigned penPointer(PenGesture *pen, int type, uint32_t flags,
                                  uint32_t triggerFlags, bool eligible) {
  bool shift = (flags & PenShift) != 0;
  if (type == PenDown) {
    pen->dragging = eligible && shift && !(flags & PenModifiers & ~(triggerFlags | PenShift));
    if (!pen->dragging) return shift ? PenPass : penRelease(pen);
    pen->drawing = true;
    return PenConsume | PenBegin;
  }
  if (!pen->dragging) return PenPass;
  if (type == PenUp) pen->dragging = false;
  if (!shift || !eligible) return PenConsume | penRelease(pen);
  return PenConsume | (pen->drawing ? PenContinue : 0);
}
