// Test the production field reader against AppKit's own accessibility
// implementation. Keep the form offscreen. Simulate only the outer focus
// chain and the conversion from AppKit NSRange values to AXValue objects.
#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#include <unistd.h>

static NSTextView *view;
static id root;
static AXError enabledError;
static BOOL forceDisabled;

static id wireRange(NSValue *object) {
  if (!object || ![object isKindOfClass:NSValue.class] ||
      strcmp(object.objCType,@encode(NSRange)) != 0) return object;
  NSRange range = object.rangeValue;
  CFRange result = CFRangeMake(range.location,range.length);
  return CFBridgingRelease(AXValueCreate(kAXValueCFRangeType,&result));
}

#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
static AXError fromView(AXUIElementRef ref, CFStringRef name, CFTypeRef *out) {
  id value = nil;
  if (CFEqual(name,kAXFrontmostAttribute)) value = @YES;
  else if (CFEqual(name,kAXFocusedWindowAttribute) || CFEqual(name,kAXWindowAttribute) ||
           CFEqual(name,kAXFocusedUIElementAttribute)) value = root;
  else if (CFEqual(name,kAXEnabledAttribute) && enabledError != kAXErrorSuccess) return enabledError;
  else if (CFEqual(name,kAXEnabledAttribute) && forceDisabled) value = @NO;
  else {
    value = [view accessibilityAttributeValue:(__bridge NSString *)name];
    if (CFEqual(name,kAXSelectedTextRangeAttribute)) value = wireRange(value);
    if (value && CFEqual(name,kAXSelectedTextRangesAttribute)) {
      NSMutableArray *ranges = [NSMutableArray array];
      for (NSValue *range in value) [ranges addObject:wireRange(range)];
      value = ranges;
    }
  }
  *out = CFBridgingRetain(value);
  return value ? kAXErrorSuccess : kAXErrorNoValue;
}

static AXError fromViewSettable(AXUIElementRef ref, CFStringRef name, Boolean *out) {
  *out = [view accessibilityIsAttributeSettable:(__bridge NSString *)name];
  return kAXErrorSuccess;
}
#pragma clang diagnostic pop

// The offscreen test has no input source. Exercise both system states
// explicitly without depending on which app the user has in front.
static BOOL simulatedSecureInput;
#define IsSecureEventInputEnabled() simulatedSecureInput
#define TESS_NATIVE 1
#define AXUIElementCopyAttributeValue fromView
#define AXUIElementIsAttributeSettable fromViewSettable
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wnullability-completeness"
#import "../../src/desktop/AXTarget.m"
#import "../../src/mac/app/EditorPaste.m"
#pragma clang diagnostic pop

int main(void) {
  @autoreleasepool {
    [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyProhibited];
    NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,350,84)
        styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    view = [[NSTextView alloc] initWithFrame:NSMakeRect(10,10,330,64)];
    view.richText = NO;
    [window.contentView addSubview:view];
    if (![window makeFirstResponder:view] || window.visible) return 2;
    root = CFBridgingRelease(AXUIElementCreateApplication(getpid()));
    simulatedSecureInput = YES;
    if (readEditor(getpid(),@"Blocked",NULL)) return 3;
    simulatedSecureInput = NO;
    EditorState *empty = readEditor(getpid(),@"Hello Earth!",NULL);
    view.string = @"Hello Earth!";
    view.selectedRange = NSMakeRange(view.string.length,0);
    EditorState *second = readEditor(getpid(),@"Next",NULL);
    BOOL spaced = [second.expected isEqualToData:fingerprint(@"Hello Earth! Next")];
    printf("consecutiveSpacing=%d\n",spaced);
    if (!spaced || ![second.insertion isEqual:@" Next"]) return 4;
    for (NSArray<NSString *> *pair in @[
      @[@"Hello",@" Next"], @[@"Hello ",@"Next"], @[@"Hello\n",@"Next"],
      @[@"Hello\u00a0",@"Next"], @[@"(",@"Next"], @[@"🌏",@" Next"], @[@"",@"Next"]
    ]) {
      if (![atCaret(pair[0],CFRangeMake(pair[0].length,0),@"Next") isEqual:pair[1]]) return 5;
    }
    for (NSString *suffix in @[@",",@".",@"!",@"?",@" Next",@"\nNext",@"世界"]) {
      if (![atCaret(@"Hello",CFRangeMake(5,0),suffix) isEqual:suffix]) return 6;
    }
    if (![atCaret(@"Hello world",CFRangeMake(5,0),@"new") isEqual:@" new"] ||
        ![atCaret(@"Hello",CFRangeMake(2,0),@"x") isEqual:@"x"] ||
        ![atCaret(@"Hello",CFRangeMake(2,3),@"x") isEqual:@"x"]) return 7;
    view.selectedRange = NSMakeRange(6,5);
    EditorState *selected = readEditor(getpid(),@"World",NULL);
    BOOL replacement = selected && selected.writable &&
      sameRange(selected.selection,CFRangeMake(6,5)) &&
      [selected.expected isEqualToData:fingerprint(@"Hello World!")];
    BOOL first = empty && empty.writable && [empty.expected isEqualToData:selected.digest];
    view.selectedRange = NSMakeRange(0,0);
    BOOL moved = selected && !unchanged(selected,readEditor(getpid(),nil,NULL));
    forceDisabled = YES;
    BOOL disabled = !readEditor(getpid(),nil,NULL);
    forceDisabled = NO;
    enabledError = kAXErrorCannotComplete;
    BOOL timeout = !readEditor(getpid(),nil,NULL);
    enabledError = kAXErrorAttributeUnsupported;
    BOOL absent = readEditor(getpid(),nil,NULL) != nil;
    view.editable = NO;
    view.selectable = YES;
    BOOL readOnly = !readEditor(getpid(),nil,NULL);
    printf("empty=%d replacement=%d movedRejected=%d disabledRejected=%d timeoutRejected=%d missingEnabled=%d readOnlyRejected=%d\n",
           first,replacement,moved,disabled,timeout,absent,readOnly);
    return first && replacement && moved && disabled && timeout && absent && readOnly ? 0 : 1;
  }
}
