#ifndef OBJC_EXCEPTION_BRIDGE_H
#define OBJC_EXCEPTION_BRIDGE_H

#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

// Lets Swift catch Obj-C NSExceptions from AVFoundation / CoreAudio (e.g. `installTapOnBus` on
// device transitions), which otherwise terminate the process.
// On exception `catching:error:` returns NO and fills `error`. Not named `tryBlock:error:`,
// because Swift renames `try`-prefixed selectors.
@interface ObjCExceptionBridge : NSObject

+ (BOOL)catching:(__attribute__((noescape)) void (^)(void))block
           error:(NSError * _Nullable __autoreleasing * _Nullable)error;

@end

NS_ASSUME_NONNULL_END

#endif /* OBJC_EXCEPTION_BRIDGE_H */
