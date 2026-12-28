#import <AppKit/AppKit.h>
#import "../../desktop/AXTarget.h"
#import "EditorPaste.h"
#import "MeetingMix.h"

NS_ASSUME_NONNULL_BEGIN
BOOL TVTestEditorGuard(void);
int TVCheckInsertion(void);
// The app receives actions only. No typed characters are stored or forwarded.
@interface TVKeys : NSObject
@property(nonatomic,copy) void (^action)(NSString *);
@property(nonatomic,copy,nullable) void (^stroke)(CGPoint,BOOL);
@property(nonatomic) BOOL active;
@property(nonatomic) BOOL drawingEnabled;
@property(nonatomic) BOOL canDraw;
@property(nonatomic,readonly) BOOL gesturesAvailable;
@property(nonatomic,readonly) BOOL pointerAvailable;
@property(nonatomic,readonly) BOOL usesSystemShortcut;
+ (BOOL)verifySystemBinding;
- (BOOL)configure:(int)code flags:(unsigned)flags modifierOnly:(BOOL)modifierOnly;
- (void)shiftFlags:(unsigned)flags;
- (void)detach;
- (void)reset;
@end
NSString * _Nullable TVKeyLegend(unsigned code);
static inline AXTarget * _Nullable TVReserve(BOOL (NS_NOESCAPE ^mayInsert)(NSString *)) {
  return [AXTarget captureIf:mayInsert];
}
static inline void TVInsert(AXTarget *target, NSString *text, void(^reply)(BOOL)) {
  [target insert:text deadline:NSDate.date.timeIntervalSince1970 * 1000 + 800 reply:reply];
}
static inline BOOL TVAccess(BOOL prompt) {
  return prompt ? AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{
    (__bridge NSString *)kAXTrustedCheckOptionPrompt:@YES
  }) : AXIsProcessTrusted();
}
NS_ASSUME_NONNULL_END
