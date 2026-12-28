// Build on macOS with -fobjc-arc -fblocks -framework AppKit -framework
// ApplicationServices -framework Carbon. No tap, live editor or general
// pasteboard. Exercise the production reader and clipboard transaction with
// synthetic web accessibility attributes and a Paste item which starts off
// disabled whenever the test board is empty.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#include <assert.h>
#include <unistd.h>

static id root, child;
static NSPasteboard *board;
static NSString *draft;
static CFRange caret;
static int actions;
static BOOL nested, protected, missingRange, usePlural, multiple, denyPaste, readOnly, textViaRange;
static BOOL staleMenu, uncertainResult, omitEnabled;

static AXError attributeForFixture(AXUIElementRef ref, CFStringRef name, CFTypeRef *out) {
  id value = nil;
  BOOL descendant = CFEqual(ref,(__bridge CFTypeRef)child);
  if (CFEqual(name,kAXFrontmostAttribute)) value = @YES;
  else if (CFEqual(name,kAXFocusedWindowAttribute) || CFEqual(name,kAXWindowAttribute)) value = root;
  else if (CFEqual(name,kAXFocusedUIElementAttribute)) value = nested ? child : root;
  else if (CFEqual(name,kAXRoleAttribute)) value = descendant ? @"AXGroup" : @"AXTextArea";
  else if (CFEqual(name,kAXSubroleAttribute) && protected) value = @"AXSecureTextField";
  else if (CFEqual(name,CFSTR("AXEditableAncestor")) && descendant) value = root;
  else if (CFEqual(name,CFSTR("AXReadOnly"))) value = @(readOnly);
  else if (CFEqual(name,kAXValueAttribute) && !textViaRange) value = draft;
  else if (CFEqual(name,kAXNumberOfCharactersAttribute)) value = @(draft.length);
  else if (CFEqual(name,kAXSelectedTextRangeAttribute) && !missingRange && !usePlural)
    value = CFBridgingRelease(AXValueCreate(kAXValueCFRangeType,&caret));
  else if (CFEqual(name,kAXSelectedTextRangesAttribute) && usePlural) {
    id range = CFBridgingRelease(AXValueCreate(kAXValueCFRangeType,&caret));
    value = multiple ? @[range,range] : @[range];
  } else if (CFEqual(name,kAXEnabledAttribute)) {
    if (!descendant && omitEnabled) return kAXErrorAttributeUnsupported;
    value = descendant ? @(!denyPaste && !staleMenu && [board stringForType:NSPasteboardTypeString].length > 0) : @YES;
    if (descendant) staleMenu = NO;
  }
  else if (CFEqual(name,kAXMenuBarAttribute)) value = child;
  else if (CFEqual(name,kAXChildrenAttribute)) value = @[child];
  else if (CFEqual(name,kAXMenuItemCmdCharAttribute)) value = @"V";
  else if (CFEqual(name,kAXMenuItemCmdModifiersAttribute)) value = @0;
  *out = CFBridgingRetain(value);
  return value ? kAXErrorSuccess : kAXErrorAttributeUnsupported;
}

static AXError textForFixture(AXUIElementRef ref, CFStringRef name, CFTypeRef parameter, CFTypeRef *out) {
  assert(CFEqual(name,kAXStringForRangeParameterizedAttribute));
  CFRange range;
  assert(AXValueGetValue((AXValueRef)parameter,kAXValueCFRangeType,&range));
  assert(!range.location && (NSUInteger)range.length == draft.length);
  *out = CFBridgingRetain(draft);
  return kAXErrorSuccess;
}

static AXError writableForFixture(AXUIElementRef field, CFStringRef name, Boolean *out) {
  *out = CFEqual(name,kAXSelectedTextRangeAttribute);
  return kAXErrorSuccess;
}

static AXError pasteForFixture(AXUIElementRef item, CFStringRef action) {
  assert(CFEqual(item,(__bridge CFTypeRef)child) && CFEqual(action,kAXPressAction));
  assert(!protected && !readOnly && !denyPaste);
  ++actions;
  NSString *words = [board stringForType:NSPasteboardTypeString];
  assert([words isEqual:@"Hello"] || [words isEqual:@" Hello"]);
  if (uncertainResult) return kAXErrorCannotComplete;
  draft = [draft stringByReplacingCharactersInRange:NSMakeRange(caret.location,caret.length) withString:words];
  caret = CFRangeMake(caret.location+words.length,0);
  return kAXErrorSuccess;
}

static AXError fixturePID(AXUIElementRef ref, pid_t *pid) { *pid = getpid(); return kAXErrorSuccess; }

static BOOL simulatedSecureInput;
#define IsSecureEventInputEnabled() simulatedSecureInput
#define TESS_NATIVE 1
#define AXUIElementGetPid fixturePID
#define AXUIElementCopyAttributeValue attributeForFixture
#define AXUIElementCopyParameterizedAttributeValue textForFixture
#define AXUIElementIsAttributeSettable writableForFixture
#define AXUIElementPerformAction pasteForFixture
// Clang treats imported implementation files as headers. These private C
// functions have no public nullability contract and compile as .m in the app.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wnullability-completeness"
#import "../../src/desktop/AXTarget.m"
#import "../../src/mac/app/EditorPaste.m"
#pragma clang diagnostic pop

static TVPasteResult exercise(BOOL move) {
  EditorState *initial = readEditor(getpid(),@"Hello",NULL);
  assert(initial && !initial.writable);
  __block int calls = 0;
  return TVPasteInEditor(asElement(root),board,NULL,initial.insertion,^BOOL{
    ++calls;
    if (move && calls == 3) caret = CFRangeMake(0,0);
    return unchanged(initial,readEditor(getpid(),nil,NULL));
  },^BOOL{
    return [initial.expected isEqualToData:fingerprint(draft)];
  });
}

int main(void) {
  @autoreleasepool {
    root = CFBridgingRelease(AXUIElementCreateApplication(getpid()));
    child = CFBridgingRelease(AXUIElementCreateSystemWide());
    board = [NSPasteboard pasteboardWithUniqueName];
    @try {
      [board clearContents];
      draft = @"";
      caret = CFRangeMake(0,0);
      nested = missingRange = YES;
      simulatedSecureInput = YES;
      assert(!readEditor(getpid(),nil,NULL) && !actions);
      simulatedSecureInput = NO;
      omitEnabled = YES;
      nested = NO;
      assert(!readEditor(getpid(),nil,NULL)); // only the selection is writable
      nested = YES;
      assert(readEditor(getpid(),nil,NULL)); // explicit editable ancestor
      omitEnabled = NO;
      assert(exercise(NO) == TVPasteConfirmed && actions == 1 && [draft isEqual:@"Hello"]);
      assert(!board.pasteboardItems.count);
      assert(!readEditor(getpid(),nil,NULL)); // ambiguous caret in nonempty text
      [board setString:@"prior" forType:NSPasteboardTypeString];
      draft = @"first 🌏 last";
      caret = CFRangeMake(6,2);
      missingRange = nested = NO;
      usePlural = textViaRange = YES;
      assert(exercise(NO) == TVPasteConfirmed && actions == 2 && [draft isEqual:@"first Hello last"]);
      assert([[board stringForType:NSPasteboardTypeString] isEqual:@"prior"]);
      assert(exercise(YES) == TVPasteUnavailable && actions == 2);
      assert([[board stringForType:NSPasteboardTypeString] isEqual:@"prior"]);
      multiple = YES;
      assert(!readEditor(getpid(),nil,NULL));
      multiple = usePlural = NO;
      protected = YES;
      assert(!readEditor(getpid(),nil,NULL));
      protected = NO;
      readOnly = YES;
      assert(!readEditor(getpid(),nil,NULL));
      readOnly = NO;
      denyPaste = YES;
      assert(exercise(NO) == TVPasteBlocked && actions == 2);
      assert([draft isEqual:@"first Hello last"]);
      denyPaste = NO;
      staleMenu = YES;
      assert(exercise(NO) == TVPasteConfirmed && actions == 3 && [draft isEqual:@"Hellofirst Hello last"]);
      uncertainResult = YES;
      assert(exercise(NO) == TVPasteSent && actions == 4 && [draft isEqual:@"Hellofirst Hello last"]);
      assert([[board stringForType:NSPasteboardTypeString] isEqual:@"prior"]);
      uncertainResult = NO;
      draft = @"";
      caret = CFRangeMake(0,0);
      double visibleAt = NSProcessInfo.processInfo.systemUptime + 0.32;
      TVPasteResult delayed = TVPasteInEditor(asElement(root),board,NULL,@"Hello",^BOOL{ return YES; },^BOOL{
        return NSProcessInfo.processInfo.systemUptime >= visibleAt && [draft isEqual:@"Hello"];
      });
      printf("delayedConfirmed=%d commands=%d\n",delayed == TVPasteConfirmed,actions-4);
      if (delayed != TVPasteConfirmed || actions != 5) return 5;
      assert(exercise(NO) == TVPasteConfirmed && actions == 6 && [draft isEqual:@"Hello Hello"]);
      assert([[board stringForType:NSPasteboardTypeString] isEqual:@"prior"]);
      puts("Nested web field, empty clipboard, UTF-16 replacement, changed cursor, multiple ranges, secure/read-only field, delayed and disabled menu, and no retry on timeout passed.");
    } @finally { [board releaseGlobally]; }
    return 0;
  }
}
