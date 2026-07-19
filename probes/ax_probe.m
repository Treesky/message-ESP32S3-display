#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <unistd.h>

static id AXCopyAttribute(AXUIElementRef element, CFStringRef attribute) {
    CFTypeRef value = NULL;
    AXError error = AXUIElementCopyAttributeValue(element, attribute, &value);
    if (error != kAXErrorSuccess || value == NULL) {
        return nil;
    }
    return CFBridgingRelease(value);
}

static NSArray<NSString *> *AXCopyActions(AXUIElementRef element) {
    CFArrayRef actionNames = NULL;
    AXError error = AXUIElementCopyActionNames(element, &actionNames);
    if (error != kAXErrorSuccess || actionNames == NULL) {
        return @[];
    }
    return CFBridgingRelease(actionNames);
}

static BOOL ShouldRecord(
    NSString *role,
    NSString *title,
    id value,
    NSString *descriptionValue,
    NSString *identifier,
    NSArray<NSString *> *actions
) {
    static NSSet<NSString *> *importantRoles;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        importantRoles = [NSSet setWithArray:@[
            (__bridge NSString *)kAXApplicationRole,
            (__bridge NSString *)kAXWindowRole,
            (__bridge NSString *)kAXSheetRole,
            (__bridge NSString *)kAXButtonRole,
            (__bridge NSString *)kAXCheckBoxRole,
            (__bridge NSString *)kAXRadioButtonRole,
            (__bridge NSString *)kAXPopUpButtonRole,
            (__bridge NSString *)kAXMenuButtonRole,
            (__bridge NSString *)kAXStaticTextRole,
        ]];
    });

    return [importantRoles containsObject:role]
        || title.length > 0
        || value != nil
        || descriptionValue.length > 0
        || identifier.length > 0
        || actions.count > 0;
}

static void DumpTree(
    AXUIElementRef element,
    NSInteger depth,
    NSInteger maxDepth,
    NSInteger *remaining,
    NSMutableArray<NSDictionary *> *records
) {
    if (depth > maxDepth || *remaining <= 0) {
        return;
    }

    *remaining -= 1;

    NSString *role = AXCopyAttribute(element, kAXRoleAttribute);
    NSString *subrole = AXCopyAttribute(element, kAXSubroleAttribute);
    NSString *title = AXCopyAttribute(element, kAXTitleAttribute);
    id rawValue = AXCopyAttribute(element, kAXValueAttribute);
    id value = [rawValue isKindOfClass:NSString.class]
            || [rawValue isKindOfClass:NSNumber.class]
        ? rawValue
        : nil;
    NSString *descriptionValue = AXCopyAttribute(element, kAXDescriptionAttribute);
    NSString *identifier = AXCopyAttribute(element, kAXIdentifierAttribute);
    NSNumber *enabled = AXCopyAttribute(element, kAXEnabledAttribute);
    NSArray<NSString *> *actions = AXCopyActions(element);
    NSArray *children = AXCopyAttribute(element, kAXChildrenAttribute) ?: @[];

    if ([role isEqualToString:(__bridge NSString *)kAXMenuBarRole]) {
        return;
    }

    if (ShouldRecord(role, title, value, descriptionValue, identifier, actions)) {
        [records addObject:@{
            @"depth": @(depth),
            @"role": role ?: [NSNull null],
            @"subrole": subrole ?: [NSNull null],
            @"title": title ?: [NSNull null],
            @"value": value ?: [NSNull null],
            @"description": descriptionValue ?: [NSNull null],
            @"identifier": identifier ?: [NSNull null],
            @"enabled": enabled ?: [NSNull null],
            @"actions": actions,
            @"childCount": @(children.count),
        }];
    }

    for (id child in children) {
        DumpTree(
            (__bridge AXUIElementRef)child,
            depth + 1,
            maxDepth,
            remaining,
            records
        );
    }
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSString *bundleIdentifier = argc > 1
            ? [NSString stringWithUTF8String:argv[1]]
            : @"com.openai.codex";

        if (argc > 2) {
            NSInteger delayMilliseconds = [[NSString stringWithUTF8String:argv[2]] integerValue];
            if (delayMilliseconds > 0) {
                usleep((useconds_t)(delayMilliseconds * 1000));
            }
        }

        if (!AXIsProcessTrusted()) {
            fprintf(stderr, "Accessibility permission is not granted to this probe.\n");
            return 2;
        }

        NSRunningApplication *targetApplication = nil;
        for (NSRunningApplication *application in NSWorkspace.sharedWorkspace.runningApplications) {
            if ([application.bundleIdentifier isEqualToString:bundleIdentifier]) {
                targetApplication = application;
                break;
            }
        }

        if (targetApplication == nil) {
            fprintf(stderr, "Application is not running: %s\n", bundleIdentifier.UTF8String);
            return 3;
        }

        AXUIElementRef applicationElement = AXUIElementCreateApplication(
            targetApplication.processIdentifier
        );

        NSInteger remaining = 5000;
        NSMutableArray<NSDictionary *> *records = [NSMutableArray array];
        DumpTree(applicationElement, 0, 40, &remaining, records);

        NSDictionary *output = @{
            @"bundleIdentifier": bundleIdentifier,
            @"pid": @(targetApplication.processIdentifier),
            @"localizedName": targetApplication.localizedName ?: @"",
            @"recordCount": @(records.count),
            @"records": records,
        };

        NSError *error = nil;
        NSData *data = [NSJSONSerialization dataWithJSONObject:output
                                                       options:NSJSONWritingPrettyPrinted
                                                         error:&error];
        if (data == nil) {
            fprintf(stderr, "Failed to encode output: %s\n", error.localizedDescription.UTF8String);
            CFRelease(applicationElement);
            return 4;
        }

        NSFileHandle *standardOutput = [NSFileHandle fileHandleWithStandardOutput];
        [standardOutput writeData:data];
        [standardOutput writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
        CFRelease(applicationElement);
    }

    return 0;
}
