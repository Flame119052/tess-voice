#import "AXTarget.h"
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>
#import <CommonCrypto/CommonDigest.h>
#ifdef TESS_NATIVE
#import "../mac/app/EditorPaste.h"
#endif
#include <dlfcn.h>
#include <unistd.h>

// macOS 27.3 added separate grants for individual editors. Resolve the two
// public ApplicationServices constants at runtime for builds using older SDKs.
static NSString *editorKey, *allApps;

BOOL TVPerEditorAccessAvailable(void) {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    CFStringRef const *key = dlsym(RTLD_DEFAULT,"kAXTrustedCheckOptionTargetBundleIdentifier");
    CFStringRef const *all = dlsym(RTLD_DEFAULT,"kAXTrustedCheckTargetAllApplications");
    if (key && all) {
      editorKey = (__bridge NSString *)*key;
      allApps = (__bridge NSString *)*all;
    }
  });
  return editorKey != nil && allApps != nil;
}

static BOOL editorTrust(NSString *editor, BOOL prompt) {
  return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{
    editorKey:editor, (__bridge NSString *)kAXTrustedCheckOptionPrompt:@(prompt)
  });
}

BOOL TVAllEditorsAccess(void) {
  return TVPerEditorAccessAvailable() ? editorTrust(allApps,NO) : AXIsProcessTrusted();
}

BOOL TVEditorAccess(NSString *bundleID, BOOL prompt) {
  if (!TVPerEditorAccessAvailable()) return AXIsProcessTrusted();
  // Never turn a missing identifier or user-provided argument into a
  // request for access to every application.
  // A standalone editor process can lack a bundle ID. It can only use
  // an existing all-editors grant, with the same PID and selection checks.
  if (!bundleID.length) return !prompt && TVAllEditorsAccess();
  if ([bundleID isEqualToString:allApps]) return NO;
  return editorTrust(bundleID,prompt);
}

// An unresponsive editor must not block shortcut release, Escape, or mic stop.
static dispatch_queue_t editorQueue(void) {
  static dispatch_queue_t queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    queue = dispatch_queue_create("local.dictation.editor", DISPATCH_QUEUE_SERIAL);
    AXUIElementRef system = AXUIElementCreateSystemWide();
    AXUIElementSetMessagingTimeout(system, 0.2f);
    CFRelease(system);
  });
  return queue;
}

static id attribute(AXUIElementRef element, CFStringRef name, AXError *status) {
  CFTypeRef value = NULL;
  AXError error = AXUIElementCopyAttributeValue(element, name, &value);
  if (status) *status = error;
  return CFBridgingRelease(value);
}

static AXUIElementRef asElement(id obj) {
  if (!obj || CFGetTypeID((__bridge CFTypeRef)obj) != AXUIElementGetTypeID()) return NULL;
  return (__bridge AXUIElementRef)obj;
}

static BOOL sameElement(id a, id b) {
  return asElement(a) && asElement(b) && CFEqual(asElement(a), asElement(b));
}

static BOOL readRange(id value, CFRange *out) {
  return value && CFGetTypeID((__bridge CFTypeRef)value) == AXValueGetTypeID() &&
         AXValueGetValue((__bridge AXValueRef)value, kAXValueCFRangeType, out) &&
         out->location >= 0 && out->length >= 0;
}

static BOOL sameRange(CFRange a, CFRange b) {
  return a.location == b.location && a.length == b.length;
}

static BOOL missingAttribute(AXError error) {
  return error == kAXErrorAttributeUnsupported || error == kAXErrorNoValue ||
         error == kAXErrorNotImplemented;
}

// A web editor may publish one range via either the singular or plural
// attribute. Never choose between conflicting ranges or multiple carets.
static BOOL selectionFrom(id single, AXError singleError, id many, AXError manyError,
                          BOOL verifiedEmpty, CFRange *out) {
  CFRange range = {0,0};
  BOOL found = singleError == kAXErrorSuccess;
  if (found ? !readRange(single,&range) : !missingAttribute(singleError)) return NO;
  if (manyError == kAXErrorSuccess) {
    if (![many isKindOfClass:NSArray.class] || [many count] > 1) return NO;
    if ([many count]) {
      CFRange other;
      if (!readRange([many firstObject],&other) || (found && !sameRange(range,other))) return NO;
      range = other;
      found = YES;
    } else if (range.length) return NO;
  } else if (!missingAttribute(manyError)) return NO;
  // Only a positively verified empty input has exactly one possible position.
  if (!found && !verifiedEmpty) return NO;
  if (verifiedEmpty && (range.location || range.length)) return NO;
  *out = range;
  return YES;
}

static BOOL writableAttribute(AXUIElementRef field, CFStringRef name) {
  Boolean writable = false;
  return AXUIElementIsAttributeSettable(field,name,&writable) == kAXErrorSuccess && writable;
}

static NSString *editorText(AXUIElementRef field) {
  AXError error;
  id value = attribute(field,kAXValueAttribute,&error);
  if (error == kAXErrorSuccess && [value isKindOfClass:NSString.class])
    return [value length] <= 1000000 ? value : nil;
  if (!missingAttribute(error)) return nil;
  id count = attribute(field,kAXNumberOfCharactersAttribute,NULL);
  if (![count isKindOfClass:NSNumber.class] || [count integerValue] < 0 || [count integerValue] > 1000000)
    return nil;
  if (![count integerValue]) return @"";
  CFRange whole = CFRangeMake(0,[count integerValue]);
  AXValueRef range = AXValueCreate(kAXValueCFRangeType,&whole);
  if (!range) return nil;
  CFTypeRef result = NULL;
  error = AXUIElementCopyParameterizedAttributeValue(field,kAXStringForRangeParameterizedAttribute,range,&result);
  CFRelease(range);
  NSString *text = CFBridgingRelease(result);
  return error == kAXErrorSuccess && [text isKindOfClass:NSString.class] &&
         text.length == (NSUInteger)whole.length ? text : nil;
}

@interface EditorState : NSObject
@property(nonatomic, strong) id application;
@property(nonatomic, strong) id window;
@property(nonatomic, strong) id focus;
@property(nonatomic, strong) id field;
@property(nonatomic) CFRange selection;
@property(nonatomic, strong) NSData *digest;
@property(nonatomic, strong) NSData *expected;
@property(nonatomic, copy) NSString *insertion;
@property(nonatomic) BOOL writable;
@end
@implementation EditorState
@end

static NSData *fingerprint(NSString *value) {
  NSData *data = [value dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
  if (!data || data.length > UINT32_MAX) return nil;
  unsigned char digest[CC_SHA256_DIGEST_LENGTH];
  CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
  return [NSData dataWithBytes:digest length:sizeof(digest)];
}

// Editable web views can represent an inserted space as a nonbreaking
// space. Allow this only after writing. Reservation checks remain byte exact.
static NSData *displayFingerprint(NSString *value) {
  return fingerprint([[value stringByReplacingOccurrencesOfString:@"\u00a0" withString:@" "]
                      stringByReplacingOccurrencesOfString:@"\r\n" withString:@"\n"]);
}

static BOOL sameEditor(EditorState *a, EditorState *b) {
  return a && b && sameElement(a.application, b.application) && sameElement(a.focus, b.focus) &&
         sameElement(a.window, b.window) && sameElement(a.field, b.field);
}

static BOOL unchanged(EditorState *before, EditorState *now) {
  return sameEditor(before, now) && sameRange(before.selection, now.selection) &&
         [before.digest isEqualToData:now.digest];
}

// Use only the verified caret boundary. Never change selection replacements
// or append a trailing space that could separate the next punctuation mark.
static NSString *atCaret(NSString *value, CFRange selection, NSString *text) {
  NSUInteger index = selection.location;
  if (!index || selection.length || !text.length) return text;
  NSCharacterSet *space = NSCharacterSet.whitespaceAndNewlineCharacterSet;
  unichar left = [value characterAtIndex:index-1], first = [text characterAtIndex:0];
  if ([space characterIsMember:left] || [space characterIsMember:first]) return text;
  NSCharacterSet *closing = [NSCharacterSet characterSetWithCharactersInString:@".,!?;:%…)]}’”»。，、！？：；"];
  if ([closing characterIsMember:first] ||
      [[NSCharacterSet characterSetWithCharactersInString:@"([{“‘«/@#_-'"] characterIsMember:left]) return text;
  if (index < value.length) {
    unichar right = [value characterAtIndex:index];
    if (![space characterIsMember:right] && ![closing characterIsMember:right]) return text;
  }
  if ((first >= 0x3040 && first <= 0x30ff) || (first >= 0x3400 && first <= 0x9fff)) return text;
  return [@" " stringByAppendingString:text];
}

#ifdef TESS_NATIVE
// No AX query targets another process. All edits use an offscreen text view.
BOOL TVTestEditorGuard(void) {
  if (![displayFingerprint(@"One\u00a0two\r\n") isEqualToData:fingerprint(@"One two\n")] ||
      [displayFingerprint(@"One two") isEqualToData:fingerprint(@"Onetwo")] ||
      [fingerprint(@"One\u00a0two") isEqualToData:fingerprint(@"One two")]) return NO;
  CFRange zero = CFRangeMake(0,0), middle = CFRangeMake(2,0), range;
  id caret = CFBridgingRelease(AXValueCreate(kAXValueCFRangeType,&middle));
  id start = CFBridgingRelease(AXValueCreate(kAXValueCFRangeType,&zero));
  const AXError none = kAXErrorNoValue, ok = kAXErrorSuccess;
  if (!selectionFrom(nil,none,nil,none,YES,&range) || !sameRange(range,zero) ||
      selectionFrom(nil,none,nil,none,NO,&range) ||
      selectionFrom(nil,kAXErrorCannotComplete,nil,none,YES,&range) ||
      selectionFrom(caret,ok,@[start],ok,NO,&range) ||
      selectionFrom(start,ok,@[start,caret],ok,NO,&range) ||
      selectionFrom(caret,ok,nil,none,YES,&range) ||
      !selectionFrom(caret,ok,@[],ok,NO,&range) || !sameRange(range,middle) ||
      !selectionFrom(nil,none,@[caret],ok,NO,&range) || !sameRange(range,middle)) return NO;
  NSTextView *view = [[NSTextView alloc] initWithFrame:NSMakeRect(0,0,320,100)];
  view.richText = NO;
  view.allowsUndo = YES;
  view.string = @"Hello Earth!";
  view.selectedRange = NSMakeRange(6,5);
  id local = CFBridgingRelease(AXUIElementCreateApplication(getpid()));
  id other = CFBridgingRelease(AXUIElementCreateSystemWide());
  EditorState *(^state)(void) = ^EditorState *{
    EditorState *value = [EditorState new];
    value.application = local;
    value.focus = local;
    value.window = local;
    value.field = local;
    value.digest = fingerprint(view.string);
    value.selection = CFRangeMake(view.selectedRange.location,view.selectedRange.length);
    return value;
  };
  EditorState *original = state();
  EditorState *moved = state();
  moved.focus = other;
  if (unchanged(original,moved)) return NO;
  moved = state();
  moved.window = other;
  if (unchanged(original,moved)) return NO;
  moved = state();
  moved.field = other;
  if (unchanged(original,moved)) return NO;
  view.selectedRange = NSMakeRange(3,0);
  if (unchanged(original,state())) return NO;
  view.string = @"Howdy Earth!";
  view.selectedRange = NSMakeRange(6,5);
  if (unchanged(original,state())) return NO;
  view.string = @"Hello Earth!";
  view.selectedRange = NSMakeRange(6,5);
  if (!unchanged(original,state())) return NO;
  [view insertText:@"World" replacementRange:view.selectedRange];
  return [view.string isEqual:@"Hello World!"] && !unchanged(original,state());
}
#endif

static BOOL inputRole(id role) {
  return [role isEqual:(__bridge NSString *)kAXTextFieldRole] ||
         [role isEqual:(__bridge NSString *)kAXTextAreaRole] ||
         [role isEqual:(__bridge NSString *)kAXComboBoxRole];
}

static BOOL safeField(AXUIElementRef field, pid_t expected, id window) {
  pid_t pid;
  if (!field || AXUIElementGetPid(field,&pid) != kAXErrorSuccess || pid != expected) return NO;
  AXError status;
  id subrole = attribute(field,kAXSubroleAttribute,&status);
  if ((status != kAXErrorSuccess && !missingAttribute(status)) ||
      [subrole isEqual:(__bridge NSString *)kAXSecureTextFieldSubrole]) return NO;
  id parent = attribute(field,kAXWindowAttribute,&status);
  return missingAttribute(status) || sameElement(window,parent);
}

// Keep the actual focused descendant as well as the editable container.
// Chromium can expose the cursor on a child inside a contenteditable field.
static EditorState *readEditorState(pid_t expected, NSString *replacement, BOOL *denied, NSString **issue) {
  if (issue) *issue = @"Secure input is active.";
  if (IsSecureEventInputEnabled()) return nil;
  if (issue) *issue = @"The original app lost focus.";
  id application = CFBridgingRelease(AXUIElementCreateApplication(expected));
  AXUIElementRef app = asElement(application);
  // macOS may allow one editor but deny another. A general trust flag
  // does not establish access to this particular application.
  AXError status;
  if (!app) return nil;
  if (![attribute(app,kAXFrontmostAttribute,&status) isEqual:@YES]) {
    if (denied && status == kAXErrorAPIDisabled) *denied = YES;
    return nil;
  }
  if (issue) *issue = @"Couldn’t verify the active window.";
  id window = attribute(app, kAXFocusedWindowAttribute, &status);
  if (!asElement(window)) {
    if (denied && status == kAXErrorAPIDisabled) *denied = YES;
    return nil;
  }
  if (issue) *issue = @"No editable cursor found. Click in a text field before dictating.";
  id focused = attribute(app, kAXFocusedUIElementAttribute, &status);
  if (denied && status == kAXErrorAPIDisabled) *denied = YES;
  id fieldObject = focused;
  AXUIElementRef field = asElement(fieldObject);
  if (!safeField(field,expected,window)) return nil;
  BOOL textRole = inputRole(attribute(field,kAXRoleAttribute,NULL));
  BOOL editableRoot = NO;
#ifdef TESS_NATIVE
  if (!textRole) {
    id container = attribute(field,CFSTR("AXEditableAncestor"),NULL);
    if (!asElement(container) && [attribute(field,CFSTR("AXEditable"),NULL) isEqual:@YES])
      container = focused;
    fieldObject = container;
    field = asElement(container);
    if (!safeField(field,expected,window)) return nil;
    editableRoot = YES;
    textRole = inputRole(attribute(field,kAXRoleAttribute,NULL));
  }
#endif
  if (!textRole && !editableRoot) return nil;
  if (issue) *issue = @"This field doesn’t allow editing.";
  // NSTextView can expose both writable text and a verified selection
  // without publishing AXEnabled. A missing optional attribute is distinct
  // from a disabled control and from an AX communication error.
  AXError enabledStatus;
  id enabled = attribute(field,kAXEnabledAttribute,&enabledStatus);
  BOOL enabledKnown = enabledStatus == kAXErrorSuccess;
  if (enabledKnown ? ![enabled isEqual:@YES] : !missingAttribute(enabledStatus)) return nil;
  if ([attribute(field,CFSTR("AXReadOnly"),NULL) isEqual:@YES]) return nil;
  BOOL writable = writableAttribute(field,kAXSelectedTextAttribute);
  if (!writable) {
#ifdef TESS_NATIVE
    // A read-only view may still let the user select text. A settable
    // selection alone is insufficient if the field omits AXEnabled.
    if (!editableRoot && !writableAttribute(field,kAXValueAttribute) &&
        ![attribute(field,CFSTR("AXEditable"),NULL) isEqual:@YES] &&
        !sameElement(fieldObject,attribute(field,CFSTR("AXEditableAncestor"),NULL)) &&
        !(enabledKnown && writableAttribute(field,kAXSelectedTextRangeAttribute))) return nil;
#else
    return nil;
#endif
  }
  AXError singleError, manyError;
  if (issue) *issue = @"Couldn’t verify the field contents.";
  id single = attribute(field,kAXSelectedTextRangeAttribute,&singleError);
  id many = attribute(field,kAXSelectedTextRangesAttribute,&manyError);
  NSString *value = editorText(field);
  if (!value) return nil;
  BOOL empty = !value.length && [attribute(field,kAXNumberOfCharactersAttribute,NULL) isEqual:@0];
  if (issue) *issue = @"Couldn’t verify the selection. Place one cursor in the field and try again.";
  CFRange selection;
  if (!selectionFrom(single,singleError,many,manyError,empty,&selection) ||
      (NSUInteger)selection.location > value.length ||
      (NSUInteger)selection.length > value.length - (NSUInteger)selection.location) return nil;

  // Keep the draft in the editor. Its transient fingerprint guards against
  // same-length edits and changes outside the original selection.
  EditorState *state = [EditorState new];
  state.application = application;
  state.window = window;
  state.focus = focused;
  state.field = fieldObject;
  state.selection = selection;
  state.digest = fingerprint(value);
  if (!state.digest) return nil;
  state.writable = writable;
  if (replacement.length) {
    state.insertion = atCaret(value,selection,replacement);
    NSString *next = [value stringByReplacingCharactersInRange:NSMakeRange(selection.location,selection.length)
                                                   withString:state.insertion];
    state.expected = displayFingerprint(next);
  }
  if (issue) *issue = nil;
  return state;
}

static EditorState *readEditor(pid_t expected, NSString *replacement, BOOL *denied) {
  return readEditorState(expected,replacement,denied,NULL);
}

// If a click or a second key arrives before the asynchronous reservation
// settles, the element read by AX may already be a different one.
static uint64_t inputCount(void) {
  return (uint64_t)CGEventSourceCounterForEventType(kCGEventSourceStateHIDSystemState, kCGEventKeyDown)
    + CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventLeftMouseDown)
    + CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventRightMouseDown)
    + CGEventSourceCounterForEventType(kCGEventSourceStateCombinedSessionState, kCGEventOtherMouseDown);
}

@interface AXTarget ()
@property(nonatomic) pid_t pid;
@property(nonatomic,copy) NSString *bundleID;
@property(nonatomic) BOOL browser;
#ifdef TESS_NATIVE
@property(nonatomic, strong) NSPasteboard *fixtureBoard;
#endif
@property(atomic) BOOL invalid;
@property(atomic,copy,readwrite,nullable) NSString *reviewReason;
@property(atomic,readwrite) BOOL requiresAccess;
@property(atomic,readwrite) BOOL pasteUnconfirmed;
@property(nonatomic) BOOL consumed;
@property(nonatomic, strong) EditorState *snapshot;
@property(nonatomic, strong) id observer;
@end

// Only the app selected for this dictation can be asked to expose its tree.
// Chromium and CEF do not ship Electron Framework.framework.
typedef enum { StandardApp, ElectronApp, ChromiumApp } EditorKind;
static EditorKind editorKind(NSRunningApplication *app) {
  NSURL *bundle = app.bundleURL;
  if (!bundle) return StandardApp;
  NSURL *frameworks = [bundle URLByAppendingPathComponent:@"Contents/Frameworks"];
  BOOL (^has)(NSString *) = ^BOOL(NSString *name) {
    return [NSFileManager.defaultManager fileExistsAtPath:[frameworks URLByAppendingPathComponent:name].path];
  };
  if (has(@"Electron Framework.framework")) return ElectronApp;
  NSString *principal = [NSBundle bundleWithURL:bundle].infoDictionary[@"NSPrincipalClass"];
  if ([principal hasSuffix:@"CrApplication"] || has(@"Chromium Embedded Framework.framework") ||
      has(@"Google Chrome Framework.framework") || has(@"Chromium Framework.framework")) return ChromiumApp;
  return StandardApp;
}

static void exposeEditor(pid_t pid, EditorKind kind) {
  AXUIElementRef root = AXUIElementCreateApplication(pid);
  if (!root) return;
  if ([attribute(root,kAXFrontmostAttribute,NULL) isEqual:@YES]) {
    CFStringRef flag = kind == ElectronApp ? CFSTR("AXManualAccessibility") : CFSTR("AXEnhancedUserInterface");
    if (![attribute(root,flag,NULL) isEqual:@YES])
      AXUIElementSetAttributeValue(root,flag,kCFBooleanTrue);
  }
  CFRelease(root);
}

static void changed(AXObserverRef observer, AXUIElementRef field, CFStringRef name, void *target) {
  (void)observer;
  (void)field;
  (void)name;
  [(__bridge AXTarget *)target invalidate];
}

@implementation AXTarget

+ (instancetype)capture {
  // The legacy bridge already handles authorization outside this method.
  if (!AXIsProcessTrusted()) return nil;
  return [self captureIf:^BOOL(NSString *name) { return YES; }];
}

+ (instancetype)captureIf:(BOOL (NS_NOESCAPE ^)(NSString *name))mayInsert {
  return [self forProcess:0 allow:mayInsert];
}

+ (instancetype)forProcess:(pid_t)expected allow:(BOOL (NS_NOESCAPE ^)(NSString *name))mayInsert {
  uint64_t count = inputCount();
  NSRunningApplication *app = NSWorkspace.sharedWorkspace.frontmostApplication;
  pid_t pid = app.processIdentifier;
  if (!app || pid <= 0 || (expected && pid != expected)) return nil;
#ifdef TESS_NATIVE
  if (pid == getpid()) return nil;
#else
  if (pid == getppid()) return nil;
#endif
  AXTarget *target = [AXTarget new];
  target->_token = NSUUID.UUID.UUIDString;
  target->_name = app.localizedName ?: @"Application";
  target.pid = pid;
  target.bundleID = app.bundleIdentifier;
  if (!mayInsert(target.name)) {
    target.invalid = YES;
    return target;
  }
  dispatch_async(editorQueue(), ^{
    @autoreleasepool {
      if (target.invalid) return;
      // Only a deliberate dictation in this editor may invoke its existing
      // Ask First rule. A consent dialog can change focus or the selection.
      // In that case this take stays in review even if access is granted.
      BOOL secure = IsSecureEventInputEnabled();
      if (secure || count != inputCount() || !app.active) {
        target.reviewReason = secure ? @"Secure input is active." :
          @"The editor changed before recording started.";
        target.invalid = YES;
        return;
      }
      if (!TVEditorAccess(target.bundleID,NO)) {
#ifdef TESS_NATIVE
        if (!expected && !target.invalid && app.active && count == inputCount())
          TVEditorAccess(target.bundleID,YES);
#endif
        [target markDenied];
        target.invalid = YES;
        return;
      }
      if (target.invalid || count != inputCount()) {
        target.invalid = YES;
        return;
      }
      EditorKind kind = editorKind(app);
      if (!expected) target.browser = kind != StandardApp;
      BOOL denied = NO;
      NSString *issue = nil;
      EditorState *state = readEditorState(pid,nil,&denied,&issue);
      if (!state && !denied && !expected && target.browser && !target.invalid && count == inputCount() &&
          !IsSecureEventInputEnabled() && TVEditorAccess(target.bundleID,NO)) {
        exposeEditor(pid,kind);
        // A web view can take several frames to publish its first caret.
        // Only retry during capture, never bind a new target at delivery.
        const useconds_t delay[] = {16000, 48000, 96000, 144000};
        for (size_t i = 0; i < sizeof(delay)/sizeof(delay[0]); ++i) {
          usleep(delay[i]);
          if (target.invalid || count != inputCount() || !app.active || !TVEditorAccess(target.bundleID,NO)) break;
          state = readEditorState(pid,nil,&denied,&issue);
          if (state || denied) break;
        }
      }
      if (!state || target.invalid || count != inputCount()) {
        if (denied) [target markDenied];
        else if (!target.invalid)
          target.reviewReason = issue ?: @"The editor or selection changed.";
        target.invalid = YES;
        return;
      }
      target.snapshot = state;
      [target observe:state];
    }
  });
  return target;
}

// Explicit reservations can await the initial snapshot. Shortcut events must
// be delivered immediately, independent of the external editor's response.
- (void)whenReady:(void (^)(BOOL))reply {
  dispatch_async(editorQueue(), ^{
    dispatch_async(dispatch_get_main_queue(), ^{ reply(!self.invalid && self.observer != nil); });
  });
}

// Invalidate even when the user switches fields and then switches back.
// Re-read all attributes at insertion as some editors coalesce AX events.
- (void)observe:(EditorState *)state {
  AXObserverRef observer = NULL;
  if (AXObserverCreate(self.pid, changed, &observer) != kAXErrorSuccess) {
    self.reviewReason = @"This editor couldn’t confirm its selection.";
    self.invalid = YES;
    return;
  }
  id retained = CFBridgingRelease(observer);
  AXUIElementRef app = asElement(state.application);
  AXUIElementRef field = asElement(state.field);
  void *context = (__bridge void *)self;
  AXObserverAddNotification(observer, app, kAXFocusedUIElementChangedNotification, context);
  AXObserverAddNotification(observer, app, kAXFocusedWindowChangedNotification, context);
  AXObserverAddNotification(observer, field, kAXSelectedTextChangedNotification, context);
  AXObserverAddNotification(observer, field, kAXValueChangedNotification, context);
  dispatch_async(dispatch_get_main_queue(), ^{
    if (self.invalid) return;
    self.observer = retained;
    CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), kCFRunLoopCommonModes);
  });
}

- (BOOL)replace:(NSString *)text deadline:(double)deadline {
  EditorState *before = self.snapshot;
  if (!before || self.invalid || !text.length) return NO;
  uint64_t count = inputCount();
  BOOL (^safe)(void) = ^BOOL{
    return !self.invalid && count == inputCount() && !IsSecureEventInputEnabled() &&
           NSDate.date.timeIntervalSince1970 * 1000 < deadline;
  };
  if (!TVEditorAccess(self.bundleID,NO)) { [self markDenied]; return NO; }
  BOOL denied = NO;
  EditorState *now = readEditor(self.pid,text,&denied);
  if (denied) { [self markDenied]; return NO; }
  if (!unchanged(before,now) || !now.expected || !safe()) {
    self.reviewReason = @"The editor or selection changed.";
    return NO;
  }
  text = now.insertion;
  // The write itself can legitimately trigger an AX value notification. A
  // postcondition only reads the same field, and never initiates a second edit.
  BOOL (^confirmed)(void) = ^BOOL{
    if (!TVEditorAccess(self.bundleID,NO) || IsSecureEventInputEnabled()) return NO;
    NSString *value = editorText(asElement(before.field));
    return value && [now.expected isEqualToData:displayFingerprint(value)];
  };
#ifdef TESS_NATIVE
  BOOL (^valid)(void) = ^BOOL{
    return safe() && TVEditorAccess(self.bundleID,NO) && unchanged(before,readEditor(self.pid,nil,NULL)) && safe();
  };
  // Web apps consume native paste events in their editing model. A successful
  // AX setter can otherwise leave the visible composer and draft out of sync.
  BOOL preferPaste = self.browser || !now.writable;
  TVPasteResult (^paste)(void) = ^TVPasteResult{
    NSInteger generation = self.clipboardGeneration;
    TVPasteResult result = TVPasteInEditor(asElement(before.application),self.fixtureBoard,&generation,text,valid,confirmed);
    self.clipboardGeneration = generation;
    self.pasteUnconfirmed = result == TVPasteSent;
    if (result == TVPasteBlocked) self.reviewReason = @"Paste is disabled in this field.";
    if (result == TVPasteUnavailable) self.reviewReason = @"Paste wasn’t available.";
    return result;
  };
  if (preferPaste) {
    TVPasteResult result = paste();
    if (result != TVPasteUnavailable || self.fixtureBoard) return result == TVPasteConfirmed;
    if (!now.writable || !valid()) return NO;
  }
#endif
  if (now.writable) {
    if (!safe()) return NO;
    AXError result = AXUIElementSetAttributeValue(asElement(before.field), kAXSelectedTextAttribute,
                                                  (__bridge CFStringRef)text);
#ifdef TESS_NATIVE
    // Only fall back after an explicit refusal. An ambiguous timeout or
    // delayed confirmation must never issue a second edit.
    if (!preferPaste && (result == kAXErrorAttributeUnsupported || result == kAXErrorNotImplemented)) {
      return paste() == TVPasteConfirmed;
    }
    if (result != kAXErrorSuccess && result != kAXErrorCannotComplete) return NO;
    BOOL success = TVWaitForInsertion(confirmed);
    self.pasteUnconfirmed = !success;
    return success;
#else
    return result == kAXErrorSuccess;
#endif
  }
  return NO;
}

- (void)insert:(NSString *)text deadline:(double)deadline reply:(void (^)(BOOL))reply {
  if (self.invalid || self.consumed || ![text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length) {
    if (!self.reviewReason) self.reviewReason = @"The editor or selection changed.";
    reply(NO);
    return;
  }
  self.consumed = YES;
  dispatch_async(editorQueue(), ^{
    @autoreleasepool {
      BOOL inserted = [self replace:text deadline:deadline];
      dispatch_async(dispatch_get_main_queue(), ^{ reply(inserted); });
    }
  });
}

- (void)markDenied {
  self.requiresAccess = YES;
  self.reviewReason = [NSString stringWithFormat:@"Allow Tess Voice to insert text in %@.",self.name];
}

- (void)checkActiveApplication {
  if (NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier != self.pid) [self invalidate];
}

- (void)invalidate {
  self.invalid = YES;
  if (self.observer) {
    AXObserverRef observer = (__bridge AXObserverRef)self.observer;
    CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), kCFRunLoopCommonModes);
    self.observer = nil;
  }
}

@end

#ifdef TESS_NATIVE
AXTarget *TVReserveFixture(pid_t pid, NSPasteboard *board, BOOL paste) {
  if (pid <= 0 || !board || [board.name isEqual:NSPasteboardNameGeneral]) return nil;
  AXTarget *target = [AXTarget forProcess:pid allow:^BOOL(NSString *name) { return YES; }];
  target.fixtureBoard = board;
  target.browser = paste;
  return target;
}
#endif
