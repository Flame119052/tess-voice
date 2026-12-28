#import "EditorPaste.h"
#import <Carbon/Carbon.h>
#include <unistd.h>

static id readAX(AXUIElementRef element, CFStringRef attribute) {
  CFTypeRef value = NULL;
  if (!element || AXUIElementCopyAttributeValue(element,attribute,&value) != kAXErrorSuccess) return nil;
  return CFBridgingRelease(value);
}

static AXUIElementRef element(id object) {
  return object && CFGetTypeID((__bridge CFTypeRef)object) == AXUIElementGetTypeID() ?
    (__bridge AXUIElementRef)object : NULL;
}

// Prefer the original app's own Paste command. An empty clipboard can
// disable this item, so look it up only after staging the dictated text.
static id pasteItem(AXUIElementRef app, double until, BOOL *disabled) {
  id bar = readAX(app,kAXMenuBarAttribute);
  NSArray *menus = readAX(element(bar),kAXChildrenAttribute);
  if (![menus isKindOfClass:NSArray.class]) return nil;
  for (id menu in menus) {
    NSArray *entries = readAX(element(menu),kAXChildrenAttribute);
    if (![entries isKindOfClass:NSArray.class]) continue;
    NSArray *items = readAX(element(entries.firstObject),kAXChildrenAttribute);
    if (![items isKindOfClass:NSArray.class]) continue;
    for (id object in items) {
      if (NSProcessInfo.processInfo.systemUptime >= until) return nil;
      AXUIElementRef item = element(object);
      NSString *key = readAX(item,kAXMenuItemCmdCharAttribute);
      if (![key isKindOfClass:NSString.class] || ![key.uppercaseString isEqualToString:@"V"] ||
          ![readAX(item,kAXMenuItemCmdModifiersAttribute) isEqual:@0]) continue;
      if (![readAX(item,kAXEnabledAttribute) isEqual:@YES]) {
        *disabled = YES;
        return nil;
      }
      return object;
    }
  }
  return nil;
}

// Only retain ordinary small clipboard items in memory for the duration of a
// single paste. Leave private, transient, promised or unreadable data alone.
static NSArray<NSPasteboardItem *> *snapshot(NSPasteboard *board) {
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 150400
  if (@available(macOS 15.4, *)) {
    if (board.accessBehavior == NSPasteboardAccessBehaviorAlwaysDeny) return nil;
  }
#endif
  NSArray *items = board.pasteboardItems;
  if (!items) return board.types && !board.types.count ? @[] : nil;
  if (items.count > 16) return nil;
  NSMutableArray *saved = [NSMutableArray array];
  NSUInteger remaining = 8*1024*1024;
  for (NSPasteboardItem *item in items) {
    if (!item.types.count || item.types.count > 24) return nil;
    for (NSString *type in item.types) {
      if ([type localizedCaseInsensitiveContainsString:@"concealed"] ||
          [type localizedCaseInsensitiveContainsString:@"transient"] ||
          [type localizedCaseInsensitiveContainsString:@"promise"]) return nil;
    }
    NSPasteboardItem *copy = [NSPasteboardItem new];
    for (NSString *type in item.types) {
      NSData *value = [item dataForType:type];
      if (!value || value.length > remaining || ![copy setData:value forType:type]) return nil;
      remaining -= value.length;
    }
    [saved addObject:copy];
  }
  return saved;
}

static BOOL withText(NSPasteboard *board, NSInteger *generation, NSString *text, BOOL (^valid)(void), BOOL (^perform)(BOOL (^stillValid)(void))) {
  NSInteger original = board.changeCount;
  NSArray *saved = snapshot(board);
  if (!saved || !valid() || board.changeCount != original) return NO;
  NSPasteboardItem *item = [NSPasteboardItem new];
  if (![item setString:text forType:NSPasteboardTypeString] ||
      ![item setData:NSData.data forType:@"org.nspasteboard.TransientType"]) return NO;
  NSInteger owner = [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
  BOOL written = [board writeObjects:@[item]];
  if (written) owner = board.changeCount;
  BOOL success = NO;
  @try {
    BOOL (^stillValid)(void) = ^BOOL{
      return board.changeCount == owner && valid() && board.changeCount == owner;
    };
    if (written && board.changeCount == owner) success = perform(stillValid);
  } @finally {
    // A copy in another app always wins, including during a slow paste.
    if (board.changeCount == owner) {
      [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
      if (saved.count) [board writeObjects:saved];
      // Only our own temporary clipboard changes may advance the recovery token.
      if (generation && *generation == original) *generation = board.changeCount;
    }
  }
  return success;
}

// Some embedded editors have no macOS Edit menu. Send only the Paste
// shortcut to the verified process. Never post globally or press Return.
static BOOL postPaste(pid_t pid, BOOL (^stillValid)(void)) {
  if (pid <= 0 || pid == getpid() || !CGPreflightPostEventAccess()) return NO;
  CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
  if (!source) return NO;
  CGEventRef down = CGEventCreateKeyboardEvent(source,kVK_ANSI_V,true);
  CGEventRef up = CGEventCreateKeyboardEvent(source,kVK_ANSI_V,false);
  CFRelease(source);
  BOOL sent = NO;
  if (down && up) {
    CGEventSetFlags(down,kCGEventFlagMaskCommand);
    CGEventSetFlags(up,kCGEventFlagMaskCommand);
    if (stillValid()) {
      CGEventPostToPid(pid,down);
      CGEventPostToPid(pid,up);
      sent = YES;
    }
  }
  if (down) CFRelease(down);
  if (up) CFRelease(up);
  return sent;
}

// Both AX setters and menu commands can finish before the editor publishes
// its value. Only repeat the read, never the edit.
BOOL TVWaitForInsertion(BOOL (^confirmed)(void)) {
  double until = NSProcessInfo.processInfo.systemUptime + 0.55;
  for (useconds_t delay = 12000; ; delay = MIN(delay * 2, 60000)) {
    if (confirmed()) return YES;
    if (NSProcessInfo.processInfo.systemUptime >= until) return NO;
    usleep(delay);
  }
}

TVPasteResult TVPasteInEditor(AXUIElementRef app, NSPasteboard *fixture, NSInteger *generation, NSString *text, BOOL (^valid)(void), BOOL (^confirmed)(void)) {
  pid_t pid;
  if (AXUIElementGetPid(app,&pid) != kAXErrorSuccess || !valid()) return TVPasteUnavailable;
  __block BOOL sent = NO, disabled = NO;
  BOOL done = withText(fixture ?: NSPasteboard.generalPasteboard,generation,text,valid,^BOOL(BOOL (^stillValid)(void)) {
    double until = NSProcessInfo.processInfo.systemUptime + 0.24;
    id item = pasteItem(app,until,&disabled);
    // A cached menu can lag the clipboard by one UI update. Re-read its
    // state once before giving up, without dispatching a disabled command.
    if (disabled && NSProcessInfo.processInfo.systemUptime + 0.02 < until && stillValid()) {
      usleep(20000);
      BOOL stillDisabled = NO;
      id refreshed = pasteItem(app,until,&stillDisabled);
      if (refreshed && !stillDisabled) {
        item = refreshed;
        disabled = NO;
      }
    }
    if (disabled) return NO;
    if (item) {
      if (!stillValid()) return NO;
      AXError result = AXUIElementPerformAction(element(item),kAXPressAction);
      sent = result != kAXErrorActionUnsupported && result != kAXErrorNotImplemented;
    } else if (!fixture) {
      sent = postPaste(pid,stillValid);
    }
    return sent && TVWaitForInsertion(confirmed);
  });
  if (disabled) return TVPasteBlocked;
  return done ? TVPasteConfirmed : sent ? TVPasteSent : TVPasteUnavailable;
}

BOOL TVCopyTranscript(NSPasteboard *board, NSInteger generation, NSString *text) {
  if (![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length ||
      board.changeCount != generation) return NO;
  NSPasteboardItem *item = [NSPasteboardItem new];
  if (![item setString:text forType:NSPasteboardTypeString] || board.changeCount != generation) return NO;
  [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
  return [board writeObjects:@[item]];
}

BOOL TVTestPrivatePaste(void) {
  NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
  @try {
    [board clearContents];
    [board setString:@"prior" forType:NSPasteboardTypeString];
    BOOL (^yes)(void) = ^BOOL{ return YES; };
    BOOL inserted = withText(board,NULL,@"dictated",yes,^BOOL(BOOL (^ready)(void)){
      return ready() && [[board stringForType:NSPasteboardTypeString] isEqual:@"dictated"];
    });
    if (!inserted || ![[board stringForType:NSPasteboardTypeString] isEqual:@"prior"]) return NO;
    NSInteger recovery = board.changeCount;
    if (withText(board,&recovery,@"pending",yes,^BOOL(BOOL (^ready)(void)){ return NO; }) ||
        !TVCopyTranscript(board,recovery,@"final") ||
        ![[board stringForType:NSPasteboardTypeString] isEqual:@"final"]) return NO;
    [board clearContents];
    [board setString:@"prior" forType:NSPasteboardTypeString];
    recovery = board.changeCount;
    __block int checks = 0;
    if (withText(board,NULL,@"blocked",^BOOL{ return ++checks == 1; },^BOOL(BOOL (^ready)(void)){ return ready(); }) ||
        ![[board stringForType:NSPasteboardTypeString] isEqual:@"prior"]) return NO;
    BOOL overwritten = withText(board,&recovery,@"dictated",yes,^BOOL(BOOL (^ready)(void)){
      [board clearContents];
      [board setString:@"new copy" forType:NSPasteboardTypeString];
      return ready();
    });
    if (overwritten || TVCopyTranscript(board,recovery,@"late") || ![[board stringForType:NSPasteboardTypeString] isEqual:@"new copy"]) return NO;
    [board clearContents];
    BOOL empty = withText(board,NULL,@"from empty",yes,^BOOL(BOOL (^ready)(void)){
      return ready() && [[board stringForType:NSPasteboardTypeString] isEqual:@"from empty"];
    });
    return empty && !board.pasteboardItems.count;
  } @finally { [board releaseGlobally]; }
}
