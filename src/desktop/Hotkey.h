#pragma once
#include <stdbool.h>
#include <stdint.h>

// kCGEventFlagMaskShift, Control, Alternate, Command, SecondaryFn.
enum { PrimaryFlags = 0x1e0000, FunctionFlag = 0x800000, EscapeKey = 53 };
typedef struct {
  int key;
  uint32_t modifiers;
  bool modifierOnly;
} Shortcut;

typedef struct {
  bool held;
  bool reserved;
  bool escape;
} KeyState;

typedef enum { KeyDown, KeyUp, FlagsChanged } KeyEvent;
enum { Pass = 0, Swallow = 1, Pressed = 2, Released = 4, Cancel = 8 };

// RegisterEventHotKey delivers press/release pairs. A modifier may be
// released before the key. Do not retrigger until its matching release.
static inline unsigned handleRegisteredKey(KeyState *state, bool down) {
  if (down) {
    if (state->reserved) return Pass;
    state->reserved = state->held = true;
    return Pressed;
  }
  bool held = state->held;
  state->reserved = state->held = false;
  return held ? Released : Pass;
}

// Only the trigger and Escape are ever withheld. In particular, holding Fn
// or Right Option does not cause the bridge to intercept unrelated typing.
static inline unsigned handleKey(KeyState *state, Shortcut shortcut, KeyEvent type,
                                int code, uint32_t flags, bool repeat, bool active) {
  if (code == EscapeKey) {
    if (type == KeyUp && state->escape) {
      state->escape = false;
      return Swallow;
    }
    if (type == KeyDown && (active || state->held || state->escape)) {
      if (state->escape || repeat) return Swallow;
      state->escape = true;
      state->held = false;
      return Cancel | Swallow;
    }
    return Pass;
  }
  if (shortcut.key < 0) return Pass;
  bool trigger = code == shortcut.key;
  // macOS adds SecondaryFn for standard F keys and other extended keyboards.
  uint32_t mask = PrimaryFlags | (shortcut.modifiers & FunctionFlag);
  bool matches = (flags & mask) == shortcut.modifiers;

  if (type == FlagsChanged && state->held &&
      (flags & shortcut.modifiers) != shortcut.modifiers) {
    state->held = false;
    return Released | (trigger && shortcut.modifierOnly ? Swallow : Pass);
  }
  if (!trigger) return Pass;
  if (type == KeyUp && state->reserved) {
    state->reserved = false;
    bool held = state->held;
    state->held = false;
    return Swallow | (held ? Released : Pass);
  }
  if (type != (shortcut.modifierOnly ? FlagsChanged : KeyDown)) return Pass;
  if (type == KeyDown && !repeat && !state->held) state->reserved = false;
  if (state->held || state->reserved) return Swallow;
  if (repeat || !matches) return Pass;
  state->held = true;
  state->reserved = !shortcut.modifierOnly;
  return Pressed | Swallow;
}
