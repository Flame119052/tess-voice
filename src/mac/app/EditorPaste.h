#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

// Once a command has been dispatched, a timeout is not permission to retry.
typedef NS_ENUM(NSInteger, TVPasteResult) { TVPasteUnavailable, TVPasteBlocked, TVPasteSent, TVPasteConfirmed };
TVPasteResult TVPasteInEditor(AXUIElementRef app, NSPasteboard *fixture, NSInteger *generation, NSString *text, BOOL (^valid)(void), BOOL (^confirmed)(void));
BOOL TVWaitForInsertion(BOOL (^confirmed)(void));
BOOL TVCopyTranscript(NSPasteboard *board, NSInteger generation, NSString *text);
BOOL TVTestPrivatePaste(void);
