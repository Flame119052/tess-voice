#import <AppKit/AppKit.h>

NS_ASSUME_NONNULL_BEGIN
// Only the opaque token and the destination's display name leave this process.
@interface AXTarget : NSObject
@property(nonatomic, readonly) NSString *token;
@property(nonatomic, readonly) NSString *name;
@property(atomic, copy, readonly, nullable) NSString *reviewReason;
@property(atomic, readonly) BOOL requiresAccess;
@property(atomic, readonly) BOOL pasteUnconfirmed;
@property(atomic) NSInteger clipboardGeneration;

+ (nullable instancetype)capture;
// Keep the app name for mode selection even when this mode is review-only.
+ (nullable instancetype)captureIf:(BOOL (NS_NOESCAPE ^)(NSString *name))mayInsert;
- (void)whenReady:(void (^)(BOOL))reply;
- (void)insert:(NSString *)text deadline:(double)deadline reply:(void (^)(BOOL))reply;
- (void)invalidate;
- (void)checkActiveApplication;
@end
BOOL TVPerEditorAccessAvailable(void);
BOOL TVEditorAccess(NSString * _Nullable bundleID, BOOL prompt);
BOOL TVAllEditorsAccess(void);
// Only the embedded diagnostic launches its own disposable editor.
#ifdef TESS_NATIVE
AXTarget * _Nullable TVReserveFixture(pid_t pid, NSPasteboard *board, BOOL paste);
#endif
NS_ASSUME_NONNULL_END
