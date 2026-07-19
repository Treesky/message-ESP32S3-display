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

static BOOL AXCopyPoint(AXUIElementRef element, CGPoint *point) {
    id rawValue = AXCopyAttribute(element, kAXPositionAttribute);
    if (rawValue == nil) {
        return NO;
    }
    AXValueRef value = (__bridge AXValueRef)rawValue;
    return AXValueGetType(value) == kAXValueCGPointType
        && AXValueGetValue(value, kAXValueCGPointType, point);
}

static BOOL AXCopySize(AXUIElementRef element, CGSize *size) {
    id rawValue = AXCopyAttribute(element, kAXSizeAttribute);
    if (rawValue == nil) {
        return NO;
    }
    AXValueRef value = (__bridge AXValueRef)rawValue;
    return AXValueGetType(value) == kAXValueCGSizeType
        && AXValueGetValue(value, kAXValueCGSizeType, size);
}

static AXError ClickElementCenter(
    AXUIElementRef element,
    NSRunningApplication *application
) {
    CGPoint position;
    CGSize size;
    if (!AXCopyPoint(element, &position) || !AXCopySize(element, &size)) {
        return kAXErrorNoValue;
    }

    [application activateWithOptions:NSApplicationActivateIgnoringOtherApps];
    usleep(200000);

    CGPoint center = CGPointMake(
        position.x + size.width / 2.0,
        position.y + size.height / 2.0
    );
    CGEventRef mouseDown = CGEventCreateMouseEvent(
        NULL,
        kCGEventLeftMouseDown,
        center,
        kCGMouseButtonLeft
    );
    CGEventRef mouseUp = CGEventCreateMouseEvent(
        NULL,
        kCGEventLeftMouseUp,
        center,
        kCGMouseButtonLeft
    );
    CGEventPost(kCGHIDEventTap, mouseDown);
    CGEventPost(kCGHIDEventTap, mouseUp);
    CFRelease(mouseDown);
    CFRelease(mouseUp);
    return kAXErrorSuccess;
}

static void FindMatchingButtons(
    AXUIElementRef element,
    NSString *needle,
    BOOL exactTitle,
    BOOL exactDescription,
    NSInteger depth,
    NSInteger maxDepth,
    NSMutableArray *matches
) {
    if (depth > maxDepth) {
        return;
    }

    NSString *role = AXCopyAttribute(element, kAXRoleAttribute);
    if ([role isEqualToString:(__bridge NSString *)kAXMenuBarRole]) {
        return;
    }

    NSString *title = AXCopyAttribute(element, kAXTitleAttribute) ?: @"";
    NSString *descriptionValue = AXCopyAttribute(element, kAXDescriptionAttribute) ?: @"";

    BOOL textMatches = exactTitle
        ? [title isEqualToString:needle]
        : (exactDescription
            ? [descriptionValue isEqualToString:needle]
            : (
            [title localizedCaseInsensitiveContainsString:needle]
            || [descriptionValue localizedCaseInsensitiveContainsString:needle]
        ));

    BOOL isPressableControl =
        exactDescription
            ? [role isEqualToString:(__bridge NSString *)kAXPopUpButtonRole]
            : (
                [role isEqualToString:(__bridge NSString *)kAXButtonRole]
                || [role isEqualToString:(__bridge NSString *)kAXPopUpButtonRole]
            );
    if (isPressableControl && textMatches) {
        [matches addObject:@{
            @"element": (__bridge id)element,
            @"depth": @(depth),
            @"title": title,
            @"description": descriptionValue,
        }];
    }

    NSArray *children = AXCopyAttribute(element, kAXChildrenAttribute) ?: @[];
    for (id child in children) {
        FindMatchingButtons(
            (__bridge AXUIElementRef)child,
            needle,
            exactTitle,
            exactDescription,
            depth + 1,
            maxDepth,
            matches
        );
    }
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 3) {
            fprintf(stderr, "Usage: ax-press-matching BUNDLE_ID NEEDLE\n");
            return 1;
        }

        if (!AXIsProcessTrusted()) {
            fprintf(stderr, "Accessibility permission is not granted.\n");
            return 2;
        }

        NSString *bundleIdentifier = [NSString stringWithUTF8String:argv[1]];
        NSString *rawNeedle = [NSString stringWithUTF8String:argv[2]];
        BOOL taskWaiting = [rawNeedle isEqualToString:@"task-waiting"];
        BOOL approvalOptions =
            [rawNeedle isEqualToString:@"approval-options"]
            || [rawNeedle isEqualToString:@"approval-options-click"];
        BOOL clickApprovalOptions =
            [rawNeedle isEqualToString:@"approval-options-click"];
        BOOL exactTitle = taskWaiting;
        NSString *needle = taskWaiting
            ? @"置顶任务 归档任务 等待批准"
            : (approvalOptions ? @"审批选项" : rawNeedle);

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
        NSMutableArray *matches = [NSMutableArray array];
        FindMatchingButtons(
            applicationElement,
            needle,
            exactTitle,
            approvalOptions,
            0,
            40,
            matches
        );

        if (matches.count == 0) {
            fprintf(stderr, "No matching AXButton found for: %s\n", needle.UTF8String);
            CFRelease(applicationElement);
            return 4;
        }

        NSArray *sortedMatches = [matches sortedArrayUsingComparator:^NSComparisonResult(
            NSDictionary *left,
            NSDictionary *right
        ) {
            return [left[@"depth"] compare:right[@"depth"]];
        }];
        NSDictionary *selected = sortedMatches.lastObject;

        AXUIElementRef selectedElement = (__bridge AXUIElementRef)selected[@"element"];
        AXError pressResult = taskWaiting || clickApprovalOptions
            ? ClickElementCenter(selectedElement, targetApplication)
            : AXUIElementPerformAction(selectedElement, kAXPressAction);
        if (approvalOptions && pressResult == kAXErrorSuccess) {
            usleep(5000000);
        }

        NSDictionary *output = @{
            @"matchCount": @(matches.count),
            @"selectedDepth": selected[@"depth"],
            @"selectedTitle": selected[@"title"],
            @"selectedDescription": selected[@"description"],
            @"pressResult": @(pressResult),
        };

        NSData *outputData = [NSJSONSerialization dataWithJSONObject:output
                                                             options:NSJSONWritingPrettyPrinted
                                                               error:nil];
        [[NSFileHandle fileHandleWithStandardOutput] writeData:outputData];
        [[NSFileHandle fileHandleWithStandardOutput]
            writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];

        CFRelease(applicationElement);
        return pressResult == kAXErrorSuccess ? 0 : 5;
    }
}
