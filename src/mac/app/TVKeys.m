#import "AppBridge.h"
#import "../../desktop/Hotkey.h"
#import "PenGesture.h"
#import <Carbon/Carbon.h>

// Get the label printed by the current keyboard layout, independently of
// any pressed keys. The saved trigger remains a physical virtual key code.
NSString *TVKeyLegend(unsigned code) {
  TISInputSourceRef layout = TISCopyCurrentKeyboardLayoutInputSource();
  if (!layout) return nil;
  CFDataRef data = TISGetInputSourceProperty(layout, kTISPropertyUnicodeKeyLayoutData);
  NSString *result = nil;
  if (data && CFDataGetLength(data) >= sizeof(UCKeyboardLayout)) {
    const UCKeyboardLayout *table = (const UCKeyboardLayout *)CFDataGetBytePtr(data);
    UInt32 dead = 0;
    UniChar chars[8];
    UniCharCount n = 0;
    if (UCKeyTranslate(table, (UInt16)code, kUCKeyActionDisplay, 0, LMGetKbdType(),
                       kUCKeyTranslateNoDeadKeysMask, &dead, 8, &n, chars) == noErr && n > 0) {
      result = [NSString stringWithCharacters:chars length:n];
    }
  }
  CFRelease(layout);
  return result;
}

// Register just the selected combination with the window server. Ordinary
// shortcuts must work even when AX permission has never been requested or
// was reset by a locally signed update. Only side-specific modifiers, Fn and
// the Shift pen gesture can use a keyboard tap. A single modifier can also
// use an existing Input Monitoring grant for flagsChanged events alone.
enum { TVSignature = 0x54535643, TVEscape = 1 };
static UInt32 carbonModifiers(uint32_t flags) {
  return ((flags & kCGEventFlagMaskControl) ? controlKey : 0) |
         ((flags & kCGEventFlagMaskAlternate) ? optionKey : 0) |
         ((flags & kCGEventFlagMaskCommand) ? cmdKey : 0) |
         ((flags & kCGEventFlagMaskShift) ? shiftKey : 0);
}

@implementation TVKeys {
  Shortcut shortcut;
  KeyState keys;
  EventHandlerRef handler;
  EventHotKeyRef registered, cancelKey, heldCancelKey, drawingCancelKey;
  UInt32 serial;
  BOOL viaTap, configured, flagsOnly;
  CFMachPortRef tap;
  CFRunLoopSourceRef source;
  NSTimer *watchdog;
  CFMachPortRef pointerTap;
  CFRunLoopSourceRef pointerSource;
  NSTimer *shiftCheck;
  BOOL shiftHeld;
  PenGesture pen;
}

- (instancetype)init {
  if ((self = [super init])) {
    shortcut.key = -1;
    serial = TVEscape;
  }
  return self;
}

- (BOOL)tapAvailable { return tap && CFMachPortIsValid(tap) && CGEventTapIsEnabled(tap); }
- (BOOL)gesturesAvailable { return !flagsOnly && self.tapAvailable; }
- (BOOL)pointerAvailable { return pointerTap && CGEventTapIsEnabled(pointerTap); }
- (BOOL)usesSystemShortcut { return registered != NULL; }

- (OSStatus)hotKey:(EventRef)event {
  EventHotKeyID token = {0};
  if (GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID, NULL, sizeof(token), NULL, &token) != noErr ||
      token.signature != TVSignature) return eventNotHandledErr;
  BOOL pressed = GetEventKind(event) == kEventHotKeyPressed;
  if (token.id == TVEscape) {
    if ((cancelKey || heldCancelKey || drawingCancelKey) && pressed && self.active) {
      keys.held = false;
      self.action(@"escape");
    }
    return noErr;
  }
  if (token.id != serial || !registered) return eventNotHandledErr;
  unsigned action = handleRegisteredKey(&keys, pressed);
  if (action == Pressed) {
    self.action(@"down");
    // On systems without input access the OS hotkey release is authoritative.
    // Reading physical keys would falsely report that every key is already up.
    if (self.gesturesAvailable) [self watch];
  } else if (action == Released) self.action(@"up");
  return noErr;
}

static OSStatus systemKey(EventHandlerCallRef next, EventRef event, void *owner) {
  (void)next;
  @autoreleasepool { return [(__bridge TVKeys *)owner hotKey:event]; }
}

- (BOOL)installHandler {
  if (handler) return YES;
  EventTypeSpec events[] = {{kEventClassKeyboard,kEventHotKeyPressed},
                            {kEventClassKeyboard,kEventHotKeyReleased}};
  return InstallEventHandler(GetApplicationEventTarget(),systemKey,2,events,
                             (__bridge void *)self,&handler) == noErr;
}

// Optional isolated app test. The OS reserves an uncommon shortcut for a
// moment. Only local Carbon commands are delivered directly to this test
// instance. No keyboard events are posted to the user's session.
+ (BOOL)verifySystemBinding {
  TVKeys *probe = [TVKeys new];
  NSMutableArray<NSString *> *seen = [NSMutableArray array];
  probe.action = ^(NSString *action) { [seen addObject:action]; };
  if (![probe installHandler]) return NO;
  EventHotKeyID token = {TVSignature,++probe->serial};
  if (RegisterEventHotKey(kVK_F19,controlKey | optionKey | cmdKey | shiftKey,token,
                          GetApplicationEventTarget(),0,&probe->registered) != noErr) return NO;
  UInt32 kinds[] = {kEventHotKeyPressed,kEventHotKeyPressed,kEventHotKeyReleased,kEventHotKeyReleased};
  for (int i = 0; i < 4; i++) {
    EventRef event = NULL;
    if (CreateEvent(NULL,kEventClassKeyboard,kinds[i],GetCurrentEventTime(),kEventAttributeNone,&event) != noErr)
      return NO;
    OSStatus status = SetEventParameter(event,kEventParamDirectObject,typeEventHotKeyID,sizeof(token),&token);
    if (status == noErr) status = SendEventToEventTarget(event,GetApplicationEventTarget());
    ReleaseEvent(event);
    if (status != noErr) return NO;
  }
  if (![seen isEqualToArray:@[@"down",@"up"]]) return NO;
  [seen removeAllObjects];
  // Exercise the same transitions used by the local AppKit panel. No
  // event tap, keyboard injection, screen capture or hardware input.
  probe.drawingEnabled = YES;
  [probe shiftFlags:kCGEventFlagMaskShift];
  probe.canDraw = YES;
  [probe shiftFlags:kCGEventFlagMaskAlternate | kCGEventFlagMaskShift];
  [probe shiftFlags:kCGEventFlagMaskAlternate | kCGEventFlagMaskShift];
  [probe shiftFlags:kCGEventFlagMaskAlternate];
  [probe shiftFlags:0];
  probe.canDraw = NO;
  [probe shiftFlags:kCGEventFlagMaskShift];
  [probe detach];
  if (![seen isEqualToArray:@[@"inkDown",@"inkUp"]]) return NO;
  [seen removeAllObjects];
  // Input Monitoring alone can observe the saved side of Option. It must
  // never swallow a modifier, even on a tap that includes drawing.
  probe->flagsOnly = YES;
  probe->viaTap = YES;
  probe->shortcut = (Shortcut){kVK_Option,kCGEventFlagMaskAlternate,true};
  probe.canDraw = YES;
  uint32_t opt = kCGEventFlagMaskAlternate;
  if ([probe receive:FlagsChanged code:kVK_RightOption flags:opt repeat:NO] ||
      [probe receive:FlagsChanged code:kVK_RightOption flags:0 repeat:NO] || seen.count ||
      [probe receive:FlagsChanged code:kVK_Option flags:opt repeat:NO] ||
      [probe receive:FlagsChanged code:kVK_Shift flags:opt|kCGEventFlagMaskShift repeat:NO] ||
      [probe receive:FlagsChanged code:kVK_Shift flags:opt repeat:NO] ||
      [probe receive:FlagsChanged code:kVK_Option flags:0 repeat:NO]) return NO;
  [probe detach];
  return [seen isEqualToArray:@[@"down",@"inkDown",@"inkUp",@"up"]];
}

- (void)removeCancelKeys {
  if (cancelKey) { UnregisterEventHotKey(cancelKey); cancelKey = NULL; }
  if (heldCancelKey) { UnregisterEventHotKey(heldCancelKey); heldCancelKey = NULL; }
  if (drawingCancelKey) { UnregisterEventHotKey(drawingCancelKey); drawingCancelKey = NULL; }
}

- (void)setActive:(BOOL)active {
  if (_active == active) return;
  _active = active;
  // A registered combination needs no event stream while idle.
  if (active && configured && self.drawingEnabled && !self.tapAvailable && TVAllEditorsAccess()) {
    [self attachTap:NO];
    if (keys.held && self.gesturesAvailable) [self watch];
  } else if (!active && !viaTap && tap) {
    [self removeTap];
  }
  if (active && configured && !self.gesturesAvailable && [self installHandler]) {
    EventHotKeyID cancel = {TVSignature,TVEscape};
    RegisterEventHotKey(EscapeKey,0,cancel,GetApplicationEventTarget(),0,&cancelKey);
    UInt32 held = keys.held ? carbonModifiers(shortcut.modifiers) : 0;
    if (held) RegisterEventHotKey(EscapeKey,held,cancel,GetApplicationEventTarget(),0,&heldCancelKey);
    if (self.drawingEnabled && !(held & shiftKey))
      RegisterEventHotKey(EscapeKey,held | shiftKey,cancel,GetApplicationEventTarget(),0,&drawingCancelKey);
  } else if (!active) [self removeCancelKeys];
}

- (void)reset {
  self.canDraw = NO;
  pen = (PenGesture){0};
  [watchdog invalidate]; watchdog = nil;
  keys = (KeyState){0};
}

- (void)interrupted {
  BOOL notify = self.active || keys.held;
  [self reset];
  if (notify) self.action(@"interrupted");
}

- (void)checkKey {
  if (!keys.held && !pen.drawing) {
    [watchdog invalidate]; watchdog = nil;
    return;
  }
  if (!self.tapAvailable) {
    [self interrupted];
    return;
  }
  CGEventSourceStateID session = kCGEventSourceStateHIDSystemState;
  CGEventFlags flags = CGEventSourceFlagsState(session);
  if (!(flags & kCGEventFlagMaskShift) && penRelease(&pen)) self.action(@"inkUp");
  if (!keys.held) return;
  BOOL pressed = flagsOnly ? (flags & shortcut.modifiers) == shortcut.modifiers :
    shortcut.key == 63 ? (flags & FunctionFlag) != 0 :
    CGEventSourceKeyState(session, (CGKeyCode)shortcut.key);
  if (!pressed || (flags & shortcut.modifiers) != shortcut.modifiers) {
    keys.held = false;
    if (!pressed) keys.reserved = false;
    self.action(@"up");
  }
}

- (void)watch {
  if (watchdog) return;
  __weak TVKeys *owner = self;
  watchdog = [NSTimer timerWithTimeInterval:0.15 repeats:YES block:^(NSTimer *timer) {
    [owner checkKey];
  }];
  [[NSRunLoop mainRunLoop] addTimer:watchdog forMode:NSRunLoopCommonModes];
}

// Only request left-button events for the lifetime of an active recording.
// The first press is reserved here, before a slow panel creation could let a
// click reach the editor. Moving the mouse without its button never draws.
- (BOOL)pointer:(CGEventType)type event:(CGEventRef)event {
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    if (penRelease(&pen)) self.action(@"inkUp");
    pen.dragging = false;
    if (pointerTap && self.canDraw && TVAllEditorsAccess()) CGEventTapEnable(pointerTap, true);
    return NO;
  }
  int input = type == kCGEventLeftMouseDown ? PenDown :
              type == kCGEventLeftMouseUp ? PenUp : PenDrag;
  unsigned result = penPointer(&pen, input, (uint32_t)CGEventGetFlags(event),
                               keys.held ? shortcut.modifiers : 0,
                               self.canDraw && self.stroke && self.gesturesAvailable);
  if (result & PenBegin) [self watch];
  if (result & (PenBegin | PenContinue)) self.stroke(CGEventGetLocation(event), (result & PenBegin) != 0);
  if (result & PenFinish) self.action(@"inkUp");
  return (result & PenConsume) != 0;
}
static CGEventRef TVPointer(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *owner) {
  @autoreleasepool {
    return [(__bridge TVKeys *)owner pointer:type event:event] ? NULL : event;
  }
}

- (void)shiftFlags:(unsigned)flags {
  if (!self.canDraw || !self.drawingEnabled || self.pointerAvailable) return;
  BOOL pressed = (flags & PenShift) != 0;
  if (shiftHeld == pressed) return;
  shiftHeld = pressed;
  self.action(pressed ? @"inkDown" : @"inkUp");
}

- (void)setCanDraw:(BOOL)canDraw {
  if (_canDraw == canDraw) return;
  _canDraw = canDraw;
  if (canDraw && self.drawingEnabled && configured && !self.gesturesAvailable) {
    // AppKit exposes the current modifier mask even when the editor only
    // allows per-app insertion. During a take, show our own mouse-receiving
    // panel while Shift is down. No typed keys or pointer stream are read.
    __weak TVKeys *owner = self;
    shiftCheck = [NSTimer timerWithTimeInterval:1.0/30 repeats:YES block:^(NSTimer *timer) {
      [owner shiftFlags:(unsigned)NSEvent.modifierFlags];
    }];
    shiftCheck.tolerance = 0.004;
    [[NSRunLoop mainRunLoop] addTimer:shiftCheck forMode:NSRunLoopCommonModes];
  } else if (canDraw && self.drawingEnabled && self.gesturesAvailable && self.stroke) {
    CGEventMask mask = CGEventMaskBit(kCGEventLeftMouseDown) |
                       CGEventMaskBit(kCGEventLeftMouseDragged) | CGEventMaskBit(kCGEventLeftMouseUp);
    pointerTap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault,
                                  mask, TVPointer, (__bridge void *)self);
    if (!pointerTap) return;
    pointerSource = CFMachPortCreateRunLoopSource(NULL, pointerTap, 0);
    CFRunLoopAddSource(CFRunLoopGetMain(), pointerSource, kCFRunLoopCommonModes);
    CGEventTapEnable(pointerTap, true);
  } else {
    [shiftCheck invalidate]; shiftCheck = nil;
    shiftHeld = NO;
    pen = (PenGesture){0};
    if (pointerSource) {
      CFRunLoopRemoveSource(CFRunLoopGetMain(), pointerSource, kCFRunLoopCommonModes);
      CFRelease(pointerSource);
      pointerSource = NULL;
    }
    if (pointerTap) { CFMachPortInvalidate(pointerTap); CFRelease(pointerTap); pointerTap = NULL; }
  }
}

- (BOOL)handle:(CGEventType)type event:(CGEventRef)event {
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    [self interrupted];
    if (tap && (flagsOnly ? CGPreflightListenEventAccess() : TVAllEditorsAccess())) CGEventTapEnable(tap, true);
    return NO;
  }
  if (flagsOnly && type != kCGEventFlagsChanged) return NO;
  KeyEvent input = type == kCGEventKeyDown ? KeyDown : type == kCGEventKeyUp ? KeyUp : FlagsChanged;
  int code = (int)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
  bool repeat = input == KeyDown && CGEventGetIntegerValueField(event, kCGKeyboardEventAutorepeat);
  uint32_t flags = (uint32_t)CGEventGetFlags(event);
  return [self receive:input code:code flags:flags repeat:repeat];
}

- (BOOL)receive:(KeyEvent)input code:(int)code flags:(uint32_t)flags repeat:(BOOL)repeat {
  if (input == FlagsChanged) {
    if (!(flags & kCGEventFlagMaskShift) && penRelease(&pen)) self.action(@"inkUp");
    // Let AppKit own the drag if this system cannot create a mouse tap.
    if (code == 56 || code == 60) [self shiftFlags:flags];
  }
  // Only one path owns a trigger. The event tap passes registered chords on
  // to the system handler. A modifier lift can still end a hold immediately.
  if (registered && keys.held && input == FlagsChanged && (flags & shortcut.modifiers) != shortcut.modifiers) {
    keys.held = false;
    self.action(@"up");
  }
  Shortcut physical = viaTap ? shortcut : (Shortcut){.key = -1};
  unsigned result = handleKey(&keys, physical, input, code, flags, repeat, self.active);
  if (result & Cancel) self.action(@"escape");
  else if (result & Pressed) { self.action(@"down"); [self watch]; }
  else if (result & Released) self.action(@"up");
  return !flagsOnly && (result & Swallow) != 0;
}
static CGEventRef TVTap(CGEventTapProxy proxy, CGEventType type, CGEventRef event, void *owner) {
  @autoreleasepool {
    return [(__bridge TVKeys *)owner handle:type event:event] ? NULL : event;
  }
}
- (BOOL)attachTap:(BOOL)modifiersOnly {
  if (tap && (!CFMachPortIsValid(tap) || flagsOnly != modifiersOnly)) [self removeTap];
  if (!tap) {
    CGEventMask mask = CGEventMaskBit(kCGEventFlagsChanged);
    if (!modifiersOnly) mask |= CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp);
    tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap,
                           modifiersOnly ? kCGEventTapOptionListenOnly : kCGEventTapOptionDefault,
                           mask, TVTap, (__bridge void *)self);
    if (!tap) return NO;
    flagsOnly = modifiersOnly;
    source = CFMachPortCreateRunLoopSource(NULL, tap, 0);
    CFRunLoopAddSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
  }
  CGEventTapEnable(tap, true);
  return CGEventTapIsEnabled(tap);
}
- (void)removeTap {
  if (source) { CFRunLoopRemoveSource(CFRunLoopGetMain(),source,kCFRunLoopCommonModes); CFRelease(source); source = NULL; }
  if (tap) { CFMachPortInvalidate(tap); CFRelease(tap); tap = NULL; }
  flagsOnly = NO;
}
- (BOOL)configure:(int)code flags:(unsigned)flags modifierOnly:(BOOL)modifierOnly {
  configured = YES;
  BOOL changed = code != shortcut.key || flags != shortcut.modifiers || modifierOnly != shortcut.modifierOnly;
  if (changed) {
    [self reset];
    if (registered) { UnregisterEventHotKey(registered); registered = NULL; }
    shortcut = (Shortcut){code,flags,modifierOnly};
  }
  BOOL special = modifierOnly || (flags & FunctionFlag);
  viaTap = NO;
  if (code >= 0 && special) {
    if (TVAllEditorsAccess()) viaTap = [self attachTap:NO];
    if (!viaTap && modifierOnly && CGPreflightListenEventAccess()) viaTap = [self attachTap:YES];
  }
  if (!viaTap && tap) [self removeTap];
  if (code < 0 || special) return viaTap;
  if (registered) return YES;
  if (![self installHandler]) return NO;
  OSStatus status = RegisterEventHotKey((UInt32)code,carbonModifiers(flags),
    (EventHotKeyID){TVSignature,++serial}, GetApplicationEventTarget(),0,&registered);
  if (status == noErr) return YES;
  registered = NULL;
  // Some recent systems decline certain Option chords through Carbon. Never
  // override another application's registered shortcut.
  if (status != eventHotKeyExistsErr && TVAllEditorsAccess()) viaTap = [self attachTap:NO];
  return viaTap;
}
- (void)detach {
  [self reset];
  [self removeTap];
  if (registered) { UnregisterEventHotKey(registered); registered = NULL; }
  [self removeCancelKeys];
  if (handler) { RemoveEventHandler(handler); handler = NULL; }
  viaTap = NO;
  configured = NO;
  shortcut.key = -1;
}
- (void)dealloc { [self detach]; }
@end
