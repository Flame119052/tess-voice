#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
#import "AXTarget.h"
#import "Hotkey.h"

static Shortcut shortcut = { .key = -1 };
static KeyState keys;
static CFMachPortRef tap;
static CFRunLoopSourceRef source;
static NSTimer *watchdog;
static BOOL active;
static AXTarget *target;

static void sendMessage(NSDictionary *message) {
  NSData *data = [NSJSONSerialization dataWithJSONObject:message options:0 error:NULL];
  if (!data || fwrite(data.bytes, 1, data.length, stdout) != data.length ||
      fputc('\n', stdout) == EOF || fflush(stdout) == EOF) _exit(1);
}

static void reply(NSNumber *identifier, id result) {
  sendMessage(@{@"id": identifier, @"result": result ?: NSNull.null});
}

static void clearTarget(void) {
  [target invalidate];
  target = nil;
}

static id capture(void) {
  clearTarget();
  target = [AXTarget capture];
  if (!target) return NSNull.null;
  return @{@"token": target.token, @"app": target.name};
}

static void interrupted(void) {
  BOOL notify = active || keys.held || target != nil;
  clearTarget();
  keys = (KeyState){0};
  active = NO;
  [watchdog invalidate];
  watchdog = nil;
  if (notify) sendMessage(@{@"event": @"interrupted"});
}

static void watchRelease(void) {
  if (watchdog) return;
  // No polling when idle. Secure Input, sleep or a disconnected keyboard
  // can prevent the normal key-up event from reaching an event tap.
  watchdog = [NSTimer scheduledTimerWithTimeInterval:0.15 repeats:YES block:^(NSTimer *timer) {
    if (!active && !keys.held) {
      [timer invalidate];
      watchdog = nil;
      return;
    }
    if (!tap || !CGEventTapIsEnabled(tap) || !AXIsProcessTrusted()) {
      interrupted();
      return;
    }
    if (!keys.held) return;
    CGEventSourceStateID session = kCGEventSourceStateHIDSystemState;
    CGEventFlags flags = CGEventSourceFlagsState(session);
    BOOL pressed = shortcut.key == 63 ? (flags & FunctionFlag) != 0 :
                   CGEventSourceKeyState(session, (CGKeyCode)shortcut.key);
    if (!pressed || (flags & shortcut.modifiers) != shortcut.modifiers) {
      keys.held = false;
      if (!pressed) keys.reserved = false;
      sendMessage(@{@"event": @"up"});
    }
  }];
}

static CGEventRef keyEvent(CGEventTapProxy proxy, CGEventType type,
                           CGEventRef event, void *context) {
  (void)proxy;
  (void)context;
  @autoreleasepool {
    if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
      interrupted();
      if (tap && AXIsProcessTrusted()) CGEventTapEnable(tap, true);
      return event;
    }
    KeyEvent input = type == kCGEventKeyDown ? KeyDown :
                     type == kCGEventKeyUp ? KeyUp : FlagsChanged;
    int code = (int)CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode);
    bool repeat = input == KeyDown && CGEventGetIntegerValueField(event, kCGKeyboardEventAutorepeat);
    unsigned action = handleKey(&keys, shortcut, input, code, (uint32_t)CGEventGetFlags(event),
                                repeat, active);
    if (action & Cancel) {
      active = NO;
      clearTarget();
      sendMessage(@{@"event": @"escape"});
    } else if (action & Pressed) {
      // A toggle's second key press must leave its first destination intact.
      id reservation = active ? NSNull.null : capture();
      sendMessage(@{@"event": @"down", @"target": reservation});
      watchRelease();
    } else if (action & Released) {
      sendMessage(@{@"event": @"up"});
    }
    return action & Swallow ? NULL : event;
  }
}

static void updateTap(BOOL trusted) {
  if (!trusted || (shortcut.key < 0 && !active)) {
    if (tap) {
      if (!trusted) interrupted();
      CFRunLoopRemoveSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
      CFMachPortInvalidate(tap);
      CFRelease(source);
      CFRelease(tap);
      source = NULL;
      tap = NULL;
    }
    return;
  }
  if (!tap) {
    CGEventMask mask = CGEventMaskBit(kCGEventKeyDown) | CGEventMaskBit(kCGEventKeyUp) |
                       CGEventMaskBit(kCGEventFlagsChanged);
    tap = CGEventTapCreate(kCGSessionEventTap, kCGHeadInsertEventTap, kCGEventTapOptionDefault,
                           mask, keyEvent, NULL);
    if (!tap) return;
    source = CFMachPortCreateRunLoopSource(NULL, tap, 0);
    CFRunLoopAddSource(CFRunLoopGetMain(), source, kCFRunLoopCommonModes);
  }
  CGEventTapEnable(tap, true);
}

static NSDictionary *status(BOOL prompt) {
  NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @(prompt)};
  BOOL trusted = AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
  updateTap(trusted);
  BOOL enabled = trusted && shortcut.key >= 0 && tap && CGEventTapIsEnabled(tap);
  return @{@"available": @YES, @"accessibility": @(trusted), @"shortcut": @(enabled)};
}

static void command(NSDictionary *message) {
  NSString *op = message[@"op"];
  NSNumber *identifier = message[@"id"];
  NSString *token = message[@"token"];
  if ([op isEqual:@"active"]) {
    active = [message[@"active"] boolValue];
    updateTap(AXIsProcessTrusted());
    if (active && tap) watchRelease();
    return;
  }
  if ([op isEqual:@"release"]) {
    if ([target.token isEqual:token]) clearTarget();
    return;
  }
  if (![identifier isKindOfClass:NSNumber.class]) return;
  if ([op isEqual:@"configure"]) {
    id combo = message[@"shortcut"];
    Shortcut next = { .key = -1 };
    if ([combo isKindOfClass:NSDictionary.class]) {
      next.key = [combo[@"key"] intValue];
      next.modifiers = [combo[@"modifiers"] unsignedIntValue];
      next.modifierOnly = [combo[@"modifierOnly"] boolValue];
    }
    if (next.key != shortcut.key || next.modifiers != shortcut.modifiers ||
        next.modifierOnly != shortcut.modifierOnly) {
      if (keys.held) interrupted();
      keys = (KeyState){0};
      shortcut = next;
    }
    reply(identifier, status(NO));
  } else if ([op isEqual:@"status"]) {
    reply(identifier, status([message[@"prompt"] boolValue]));
  } else if ([op isEqual:@"capture"]) {
    id reservation = capture();
    AXTarget *requested = target;
    if (!requested) {
      reply(identifier, nil);
      return;
    }
    [requested whenReady:^(BOOL ready) {
      if (target == requested && !ready) clearTarget();
      reply(identifier, ready && target == requested ? reservation : nil);
    }];
  } else if ([op isEqual:@"insert"] && [target.token isEqual:token]) {
    AXTarget *original = target;
    [original insert:message[@"text"] deadline:[message[@"deadline"] doubleValue]
               reply:^(BOOL inserted) {
      if (target == original) clearTarget();
      reply(identifier, @(inserted));
    }];
  } else {
    reply(identifier, nil);
  }
}

static void readInput(void) {
  char *line = NULL;
  size_t capacity = 0;
  ssize_t length;
  while ((length = getline(&line, &capacity, stdin)) > 0) {
    @autoreleasepool {
      if (length > 1024 * 1024) break;
      NSData *data = [NSData dataWithBytes:line length:(NSUInteger)length];
      id message = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
      if (![message isKindOfClass:NSDictionary.class]) break;
      dispatch_async(dispatch_get_main_queue(), ^{ command(message); });
    }
  }
  // The host disappeared. No late AX work is allowed after stdin closes.
  free(line);
  _exit(0);
}

int main(void) {
  @autoreleasepool {
    signal(SIGPIPE, SIG_IGN);
    NSNotificationCenter *events = NSWorkspace.sharedWorkspace.notificationCenter;
    [events addObserverForName:NSWorkspaceDidActivateApplicationNotification object:nil
                        queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
      (void)note;
      clearTarget();
    }];
    for (NSString *name in @[NSWorkspaceWillSleepNotification, NSWorkspaceSessionDidResignActiveNotification]) {
      [events addObserverForName:name object:nil queue:NSOperationQueue.mainQueue
                      usingBlock:^(NSNotification *note) {
        (void)note;
        interrupted();
      }];
    }
    [NSRunLoop.mainRunLoop addPort:NSPort.port forMode:NSDefaultRunLoopMode];
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{ readInput(); });
    [NSRunLoop.mainRunLoop run];
  }
  return 0;
}
