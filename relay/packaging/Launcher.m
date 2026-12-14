#import <AppKit/AppKit.h>
#import <CoreServices/CoreServices.h>

static BOOL installRelay(void) {
    NSFileManager *files = NSFileManager.defaultManager;
    NSURL *source = NSBundle.mainBundle.bundleURL;
    NSURL *apps = [files.homeDirectoryForCurrentUser URLByAppendingPathComponent:@"Applications"];
    NSURL *target = [apps URLByAppendingPathComponent:@"OPS AI Relay.app"];
    if (![files createDirectoryAtURL:apps withIntermediateDirectories:YES attributes:nil error:NULL]) return NO;
    if (![source.URLByResolvingSymlinksInPath.path isEqual:target.URLByResolvingSymlinksInPath.path]) {
        BOOL exists = [files fileExistsAtPath:target.path];
        if (exists && ![[NSBundle bundleWithURL:target].bundleIdentifier isEqual:NSBundle.mainBundle.bundleIdentifier]) return NO;
        NSURL *stage = [apps URLByAppendingPathComponent:NSUUID.UUID.UUIDString];
        if (![files copyItemAtURL:source toURL:stage error:NULL]) return NO;
        BOOL ok = exists ? [files replaceItemAtURL:target withItemAtURL:stage backupItemName:nil options:0 resultingItemURL:NULL error:NULL]
                         : [files moveItemAtURL:stage toURL:target error:NULL];
        if (!ok) {
            [files removeItemAtURL:stage error:NULL];
            return NO;
        }
    }
    return LSRegisterURL((__bridge CFURLRef)target, true) == noErr;
}

// Launch Services sends URLs as Apple events, including when the app is running.
@interface RelayLauncher : NSObject <NSApplicationDelegate>
@property NSUInteger running;
@property BOOL openedURL;
@end

@implementation RelayLauncher
- (void)quitIfIdle {
    if (!self.running) [NSApp terminate:nil];
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    if (self.openedURL) return;
    NSAlert *alert = [NSAlert new];
    alert.messageText = installRelay() ? @"已为当前用户安装 OPS AI Relay" : @"OPS AI Relay 安装失败，请检查 ~/Applications";
    [alert runModal];
    [self quitIfIdle];
}

- (void)application:(NSApplication *)app openURLs:(NSArray<NSURL *> *)urls {
    self.openedURL = YES;
    if (urls.count != 1 || ![urls.firstObject.scheme isEqualToString:@"opsrelay"]) { [self quitIfIdle]; return; }
    NSTask *task = [NSTask new];
    task.executableURL = [NSBundle.mainBundle.bundleURL URLByAppendingPathComponent:@"Contents/MacOS/ops-ai-relay"];
    task.arguments = @[urls.firstObject.absoluteString];
    task.terminationHandler = ^(NSTask *finished) {
        dispatch_async(dispatch_get_main_queue(), ^{
            self.running--;
            [self quitIfIdle];
        });
    };
    if ([task launchAndReturnError:NULL]) self.running++;
    else [self quitIfIdle];
}
@end

int main(void) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        RelayLauncher *delegate __attribute__((objc_precise_lifetime)) = [RelayLauncher new];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
