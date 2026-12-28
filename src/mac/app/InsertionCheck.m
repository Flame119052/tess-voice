// Opt-in end-to-end check for the signed app. The only possible destination
// is our own fresh child. No audio, user clipboard, key posting or library.
#import "AppBridge.h"
#import <Carbon/Carbon.h>
#include <poll.h>
#include <unistd.h>

@interface TVSampleEditor : NSObject
@property(nonatomic,strong) NSTextView *text;
@property(nonatomic,strong) NSPasteboard *board;
@property(nonatomic) int pastes;
@end
@implementation TVSampleEditor
- (void)insertSample:(id)sender {
  if (!self.text.window.isKeyWindow || !NSApp.active) return;
  NSString *value = [self.board stringForType:NSPasteboardTypeString];
  if (![value isEqual:@"Hello Earth!"]) return;
  ++self.pastes;
  [self.text insertText:value replacementRange:self.text.selectedRange];
}
@end

static NSPasteboard *testBoard(NSUUID *nonce) {
  return [NSPasteboard pasteboardWithName:[@"local.tessvoice.fixture." stringByAppendingString:nonce.UUIDString]];
}

// Report readiness only when the child actually owns a focused editor.
// The parent never needs to infer this from process launch timing.
static void signalReady(NSTextView *text) {
  if (NSApp.active && text.window.keyWindow && text.window.firstResponder == text) {
    if (write(STDOUT_FILENO,"r",1) != 1) _exit(75);
    return;
  }
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,20*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
    signalReady(text);
  });
}

static int editor(NSUUID *nonce) {
  [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyRegular];
  TVSampleEditor *sample = [TVSampleEditor new];
  sample.board = testBoard(nonce);
  NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,350,84)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
  window.title = @"Tess Voice · Checking paste";
  [window center];
  sample.text = [[NSTextView alloc] initWithFrame:NSMakeRect(10,10,330,64)];
  sample.text.richText = NO;
  sample.text.automaticSpellingCorrectionEnabled = NO;
  [window.contentView addSubview:sample.text];
  NSMenu *bar = [NSMenu new];
  NSMenuItem *app = [bar addItemWithTitle:@"Tess Voice" action:NULL keyEquivalent:@""];
  app.submenu = [[NSMenu alloc] initWithTitle:@"Tess Voice"];
  NSMenuItem *edit = [bar addItemWithTitle:@"Edit" action:NULL keyEquivalent:@""];
  edit.submenu = [[NSMenu alloc] initWithTitle:@"Edit"];
  NSMenuItem *paste = [edit.submenu addItemWithTitle:@"Paste" action:@selector(insertSample:) keyEquivalent:@"v"];
  paste.target = sample;
  NSApp.mainMenu = bar;
  [NSApp finishLaunching];
  [window makeKeyAndOrderFront:nil];
  [window makeMainWindow];
  [window makeFirstResponder:sample.text];
  [NSApp activateIgnoringOtherApps:YES];
  dispatch_async(dispatch_get_main_queue(),^{ signalReady(sample.text); });
  // Never leave a window behind if the parent is interrupted.
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW,7*NSEC_PER_SEC),dispatch_get_main_queue(),^{ _exit(70); });
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{
    char command;
    while (read(STDIN_FILENO,&command,1) == 1) {
      dispatch_sync(dispatch_get_main_queue(),^{
        if (!NSApp.active || !window.keyWindow) _exit(71);
        if (command == 's') {
          if (sample.pastes != 1 || ![sample.text.string isEqual:@"Hello Earth!"]) _exit(72);
          sample.text.selectedRange = NSMakeRange(6,5);
        } else if (command == 'm') {
          if (![sample.text.string isEqual:@"Hello World!"]) _exit(73);
          sample.text.selectedRange = NSMakeRange(0,0);
        } else if (command == 'q') {
          _exit([sample.text.string isEqual:@"Hello World!"] && sample.pastes == 1 ? 0 : 74);
        }
        if (write(STDOUT_FILENO,&command,1) != 1) _exit(75);
      });
    }
    _exit(75);
  });
  [NSApp run];
  return 0;
}

static BOOL until(BOOL (^finished)(void), double timeout) {
  NSDate *end = [NSDate dateWithTimeIntervalSinceNow:timeout];
  while (!finished() && end.timeIntervalSinceNow > 0)
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:.008]];
  return finished();
}

static BOOL childReady(NSTask *child, char expected) {
  int fd = [child.standardOutput fileHandleForReading].fileDescriptor;
  if (!until(^BOOL{
    struct pollfd response = {fd,POLLIN,0};
    return !child.running || poll(&response,1,0) > 0;
  },1.5) || !child.running) return NO;
  char result;
  return read(fd,&result,1) == 1 && result == expected;
}

static BOOL insertSample(NSTask *child, NSPasteboard *board, BOOL paste, BOOL move) {
  if (!child.running) return NO;
  AXTarget *target = TVReserveFixture(child.processIdentifier,board,paste);
  if (!target) { puts("Disposable editor is no longer focused."); return NO; }
  @try {
    __block int ready = -1;
    [target whenReady:^(BOOL ok){ ready = ok; }];
    if (!until(^BOOL{ return ready >= 0; },1) || !ready || !child.running) {
      printf("Disposable editor reservation failed (ready=%d, accessRequired=%d). %s\n",
             ready,target.requiresAccess,target.reviewReason.UTF8String ?: "Focus or selection changed.");
      return NO;
    }
    if (move) {
      [[child.standardInput fileHandleForWriting] writeData:[@"m" dataUsingEncoding:NSUTF8StringEncoding]];
      if (!childReady(child,'m')) return NO;
    }
    __block int success = -1;
    TVInsert(target,paste ? @"Hello Earth!" : @"World",^(BOOL ok){ success = ok; });
    if (until(^BOOL{ return success >= 0; },1.3) && success == !move) return YES;
    printf("Disposable editor write failed (result=%d, paste=%d, moved=%d). %s\n",
           success,paste,move,target.reviewReason.UTF8String ?: "No response.");
    return NO;
  } @finally { [target invalidate]; }
}

int TVCheckInsertion(void) {
  NSArray<NSString *> *args = NSProcessInfo.processInfo.arguments;
  NSUInteger index = [args indexOfObject:@"--sample-window"];
  if (index != NSNotFound) {
    if (index+1 >= args.count) return 64;
    NSUUID *nonce = [[NSUUID alloc] initWithUUIDString:args[index+1]];
    if (!nonce) return 64;
    return editor(nonce);
  }
  if (!TVAllEditorsAccess()) { puts("skipped: no global editor grant"); return 77; }
  if (IsSecureEventInputEnabled()) { puts("skipped: secure input is active"); return 78; }
  [NSApplication.sharedApplication setActivationPolicy:NSApplicationActivationPolicyAccessory];
  [NSApp finishLaunching];
  NSUUID *nonce = NSUUID.UUID;
  NSPasteboard *board = testBoard(nonce);
  [board clearContents];
  [board setString:@"prior" forType:NSPasteboardTypeString];
  NSTask *child = [NSTask new];
  child.executableURL = NSBundle.mainBundle.executableURL;
  child.arguments = @[@"--check-insertion",@"--sample-window",nonce.UUIDString];
  NSPipe *input = [NSPipe pipe];
  child.standardInput = input;
  child.standardOutput = [NSPipe pipe];
  @try {
    if (![child launchAndReturnError:nil]) return 65;
    if (!childReady(child,'r') || !until(^BOOL{
      return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == child.processIdentifier;
    },1.5)) return 66;
    if (!insertSample(child,board,YES,NO) || ![[board stringForType:NSPasteboardTypeString] isEqual:@"prior"]) return 67;
    [input.fileHandleForWriting writeData:[@"s" dataUsingEncoding:NSUTF8StringEncoding]];
    if (!childReady(child,'s')) return 68;
    if (!insertSample(child,board,NO,NO)) return 68;
    if (!insertSample(child,board,NO,YES)) return 69;
    [input.fileHandleForWriting writeData:[@"q" dataUsingEncoding:NSUTF8StringEncoding]];
    [child waitUntilExit];
    if (child.terminationStatus != 0) return child.terminationStatus;
    puts("Empty editor paste, private clipboard restore, selection replacement and caret-move rejection passed.");
    return 0;
  } @finally {
    [input.fileHandleForWriting closeFile];
    [board releaseGlobally];
  }
}
