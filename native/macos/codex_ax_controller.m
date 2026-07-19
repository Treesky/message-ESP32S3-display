#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <string.h>
#import <unistd.h>

static id AXCopyAttribute(AXUIElementRef element, CFStringRef attribute) {
    CFTypeRef value = NULL;
    AXError error = AXUIElementCopyAttributeValue(element, attribute, &value);
    if (error != kAXErrorSuccess || value == NULL) {
        return nil;
    }
    return CFBridgingRelease(value);
}

static NSString *AXStringAttribute(
    AXUIElementRef element,
    CFStringRef attribute
) {
    id value = AXCopyAttribute(element, attribute);
    return [value isKindOfClass:NSString.class] ? value : @"";
}

static NSArray *AXChildren(AXUIElementRef element) {
    id value = AXCopyAttribute(element, kAXChildrenAttribute);
    return [value isKindOfClass:NSArray.class] ? value : @[];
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

static BOOL AXClickCenter(AXUIElementRef element) {
    CGPoint position;
    CGSize size;
    if (!AXCopyPoint(element, &position) || !AXCopySize(element, &size)) {
        return NO;
    }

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
    if (mouseDown == NULL || mouseUp == NULL) {
        if (mouseDown != NULL) {
            CFRelease(mouseDown);
        }
        if (mouseUp != NULL) {
            CFRelease(mouseUp);
        }
        return NO;
    }

    CGEventPost(kCGHIDEventTap, mouseDown);
    CGEventPost(kCGHIDEventTap, mouseUp);
    CFRelease(mouseDown);
    CFRelease(mouseUp);
    return YES;
}

static BOOL AXElementContainsText(
    AXUIElementRef element,
    NSString *expected,
    NSInteger depth
) {
    if (depth > 12) {
        return NO;
    }

    NSArray<NSString *> *values = @[
        AXStringAttribute(element, kAXTitleAttribute),
        AXStringAttribute(element, kAXValueAttribute),
        AXStringAttribute(element, kAXDescriptionAttribute),
    ];
    for (NSString *value in values) {
        if (expected.length == 0 || [value containsString:expected]) {
            return YES;
        }
    }

    for (id child in AXChildren(element)) {
        if (AXElementContainsText(
            (__bridge AXUIElementRef)child,
            expected,
            depth + 1
        )) {
            return YES;
        }
    }
    return NO;
}

static AXUIElementRef AXFindApprovalForm(
    AXUIElementRef element,
    NSString *expectedCommand,
    NSInteger depth
) {
    if (depth > 40) {
        return NULL;
    }

    NSString *role = AXStringAttribute(element, kAXRoleAttribute);
    if ([role isEqualToString:(__bridge NSString *)kAXMenuBarRole]) {
        return NULL;
    }

    NSString *subrole = AXStringAttribute(element, kAXSubroleAttribute);
    if (
        [role isEqualToString:(__bridge NSString *)kAXGroupRole]
        && [subrole isEqualToString:@"AXLandmarkForm"]
    ) {
        id rawParent = AXCopyAttribute(element, kAXParentAttribute);
        AXUIElementRef parent = rawParent == nil
            ? NULL
            : (__bridge AXUIElementRef)rawParent;
        BOOL commandMatches =
            expectedCommand.length == 0
            || AXElementContainsText(element, expectedCommand, 0)
            || (
                parent != NULL
                && AXElementContainsText(parent, expectedCommand, 0)
            );
        if (commandMatches) {
            CFRetain(element);
            return element;
        }
    }

    for (id child in AXChildren(element)) {
        AXUIElementRef match = AXFindApprovalForm(
            (__bridge AXUIElementRef)child,
            expectedCommand,
            depth + 1
        );
        if (match != NULL) {
            return match;
        }
    }
    return NULL;
}

static AXUIElementRef AXFindControl(
    AXUIElementRef element,
    NSString *expectedRole,
    NSArray<NSString *> *acceptedText,
    NSInteger depth
) {
    if (depth > 40) {
        return NULL;
    }

    NSString *role = AXStringAttribute(element, kAXRoleAttribute);
    if ([role isEqualToString:(__bridge NSString *)kAXMenuBarRole]) {
        return NULL;
    }

    if ([role isEqualToString:expectedRole]) {
        NSArray<NSString *> *values = @[
            AXStringAttribute(element, kAXTitleAttribute),
            AXStringAttribute(element, kAXValueAttribute),
            AXStringAttribute(element, kAXDescriptionAttribute),
        ];
        for (NSString *value in values) {
            if ([acceptedText containsObject:value]) {
                CFRetain(element);
                return element;
            }
        }
    }

    for (id child in AXChildren(element)) {
        AXUIElementRef match = AXFindControl(
            (__bridge AXUIElementRef)child,
            expectedRole,
            acceptedText,
            depth + 1
        );
        if (match != NULL) {
            return match;
        }
    }
    return NULL;
}

static void AXCollectWaitingButtons(
    AXUIElementRef element,
    NSInteger depth,
    NSMutableArray *matches
) {
    if (depth > 40) {
        return;
    }

    NSString *role = AXStringAttribute(element, kAXRoleAttribute);
    if ([role isEqualToString:(__bridge NSString *)kAXMenuBarRole]) {
        return;
    }

    NSString *title = AXStringAttribute(element, kAXTitleAttribute);
    BOOL waitingTitle =
        [title containsString:@"等待批准"]
        || [title localizedCaseInsensitiveContainsString:@"waiting for approval"];
    if (
        [role isEqualToString:(__bridge NSString *)kAXButtonRole]
        && waitingTitle
    ) {
        [matches addObject:(__bridge id)element];
    }

    for (id child in AXChildren(element)) {
        AXCollectWaitingButtons(
            (__bridge AXUIElementRef)child,
            depth + 1,
            matches
        );
    }
}

static void AXRestoreFrontmostApplication(
    NSRunningApplication *previousApplication,
    NSRunningApplication *targetApplication
) {
    if (
        previousApplication != nil
        && previousApplication.processIdentifier
            != targetApplication.processIdentifier
    ) {
        [previousApplication activateWithOptions:0];
    }
}

static AXUIElementRef AXFindOrNavigateToApproval(
    AXUIElementRef applicationElement,
    NSRunningApplication *targetApplication,
    NSString *expectedCommand
) {
    AXUIElementRef form = AXFindApprovalForm(
        applicationElement,
        expectedCommand,
        0
    );
    if (form != NULL) {
        return form;
    }

    NSMutableArray *waitingButtons = [NSMutableArray array];
    AXCollectWaitingButtons(applicationElement, 0, waitingButtons);
    NSRunningApplication *previousApplication =
        NSWorkspace.sharedWorkspace.frontmostApplication;

    for (id rawButton in [waitingButtons reverseObjectEnumerator]) {
        AXUIElementRef button = (__bridge AXUIElementRef)rawButton;
        AXUIElementPerformAction(button, kAXPressAction);
        usleep(300000);
        form = AXFindApprovalForm(applicationElement, expectedCommand, 0);
        if (form != NULL) {
            AXRestoreFrontmostApplication(
                previousApplication,
                targetApplication
            );
            return form;
        }

        [targetApplication activateWithOptions:0];
        usleep(100000);
        AXClickCenter(button);
        usleep(500000);
        form = AXFindApprovalForm(applicationElement, expectedCommand, 0);
        if (form != NULL) {
            AXRestoreFrontmostApplication(
                previousApplication,
                targetApplication
            );
            return form;
        }
    }

    AXRestoreFrontmostApplication(previousApplication, targetApplication);
    return NULL;
}

static BOOL AXWaitForApprovalToDisappear(
    AXUIElementRef applicationElement,
    NSString *expectedCommand
) {
    for (NSInteger attempt = 0; attempt < 5; attempt++) {
        usleep(200000);
        AXUIElementRef form = AXFindApprovalForm(
            applicationElement,
            expectedCommand,
            0
        );
        if (form == NULL) {
            return YES;
        }
        CFRelease(form);
    }
    return NO;
}

static NSDictionary *AXInspect(
    AXUIElementRef applicationElement,
    NSRunningApplication *targetApplication,
    NSString *expectedCommand
) {
    AXUIElementRef form = AXFindOrNavigateToApproval(
        applicationElement,
        targetApplication,
        expectedCommand
    );
    if (form == NULL) {
        return @{
            @"found": @NO,
            @"reason": @"matching_approval_not_found",
        };
    }

    AXUIElementRef approveOnce = AXFindControl(
        form,
        (__bridge NSString *)kAXButtonRole,
        @[@"允许一次", @"Allow once"],
        0
    );
    AXUIElementRef approvalOptions = AXFindControl(
        form,
        (__bridge NSString *)kAXPopUpButtonRole,
        @[@"审批选项", @"Approval options"],
        0
    );
    NSDictionary *result = @{
        @"found": @YES,
        @"capabilities": @{
            @"approve_once": approveOnce != NULL ? @YES : @NO,
            @"approve_for_session": approvalOptions != NULL ? @YES : @NO,
        },
    };

    if (approveOnce != NULL) {
        CFRelease(approveOnce);
    }
    if (approvalOptions != NULL) {
        CFRelease(approvalOptions);
    }
    CFRelease(form);
    return result;
}

static NSDictionary *AXAct(
    AXUIElementRef applicationElement,
    NSRunningApplication *targetApplication,
    NSString *expectedCommand,
    NSString *requestedAction
) {
    AXUIElementRef form = AXFindOrNavigateToApproval(
        applicationElement,
        targetApplication,
        expectedCommand
    );
    if (form == NULL) {
        return @{
            @"accepted": @NO,
            @"reason": @"matching_approval_not_found",
        };
    }

    if ([requestedAction isEqualToString:@"approve_once"]) {
        AXUIElementRef button = AXFindControl(
            form,
            (__bridge NSString *)kAXButtonRole,
            @[@"允许一次", @"Allow once"],
            0
        );
        CFRelease(form);
        if (button == NULL) {
            return @{
                @"accepted": @NO,
                @"reason": @"approve_once_unavailable",
            };
        }

        NSRunningApplication *previousApplication =
            NSWorkspace.sharedWorkspace.frontmostApplication;
        [targetApplication activateWithOptions:0];
        usleep(150000);
        BOOL clicked = AXClickCenter(button);
        CFRelease(button);
        BOOL closed = clicked && AXWaitForApprovalToDisappear(
            applicationElement,
            expectedCommand
        );
        AXRestoreFrontmostApplication(previousApplication, targetApplication);
        return @{
            @"accepted": closed ? @YES : @NO,
            @"reason": closed
                ? @"accepted"
                : (
                    clicked
                        ? @"approval_did_not_close"
                        : @"approve_once_click_failed"
                ),
        };
    }

    if ([requestedAction isEqualToString:@"approve_for_session"]) {
        AXUIElementRef options = AXFindControl(
            form,
            (__bridge NSString *)kAXPopUpButtonRole,
            @[@"审批选项", @"Approval options"],
            0
        );
        CFRelease(form);
        if (options == NULL) {
            return @{
                @"accepted": @NO,
                @"reason": @"session_approval_unavailable",
            };
        }

        NSRunningApplication *previousApplication =
            NSWorkspace.sharedWorkspace.frontmostApplication;
        [targetApplication activateWithOptions:0];
        usleep(150000);
        BOOL clicked = AXClickCenter(options);
        CFRelease(options);
        if (!clicked) {
            AXRestoreFrontmostApplication(
                previousApplication,
                targetApplication
            );
            return @{
                @"accepted": @NO,
                @"reason": @"approval_options_click_failed",
            };
        }

        usleep(300000);
        AXUIElementRef menuItem = AXFindControl(
            applicationElement,
            (__bridge NSString *)kAXMenuItemRole,
            @[
                @"允许类似命令",
                @"Allow similar commands",
                @"允许此对话",
                @"Allow this conversation",
                @"允许所有编辑",
                @"Allow all edits",
            ],
            0
        );
        if (menuItem == NULL) {
            AXRestoreFrontmostApplication(
                previousApplication,
                targetApplication
            );
            return @{
                @"accepted": @NO,
                @"reason": @"session_approval_menu_item_not_found",
            };
        }

        BOOL menuItemClicked = AXClickCenter(menuItem);
        CFRelease(menuItem);
        BOOL closed = menuItemClicked && AXWaitForApprovalToDisappear(
            applicationElement,
            expectedCommand
        );
        AXRestoreFrontmostApplication(previousApplication, targetApplication);
        return @{
            @"accepted": closed ? @YES : @NO,
            @"reason": closed
                ? @"accepted"
                : (
                    menuItemClicked
                        ? @"approval_did_not_close"
                        : @"session_approval_menu_click_failed"
                ),
        };
    }

    CFRelease(form);
    return @{
        @"accepted": @NO,
        @"reason": @"unsupported_action",
    };
}

static void WriteJSON(NSDictionary *output) {
    NSError *error = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:output
                                                   options:0
                                                     error:&error];
    if (data == nil) {
        fprintf(
            stderr,
            "Failed to encode JSON: %s\n",
            error.localizedDescription.UTF8String
        );
        exit(5);
    }
    NSFileHandle *stdoutHandle = NSFileHandle.fileHandleWithStandardOutput;
    [stdoutHandle writeData:data];
    [stdoutHandle writeData:[@"\n" dataUsingEncoding:NSUTF8StringEncoding]];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 2) {
            fprintf(
                stderr,
                "Usage: codex-ax-controller "
                "inspect|act|check-accessibility|request-accessibility\n"
            );
            return 1;
        }
        BOOL checksAccessibility =
            strcmp(argv[1], "check-accessibility") == 0;
        BOOL requestsAccessibility =
            strcmp(argv[1], "request-accessibility") == 0;
        if (checksAccessibility || requestsAccessibility) {
            BOOL trusted = NO;
            if (requestsAccessibility) {
                NSDictionary *options = @{
                    (__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES,
                };
                trusted = AXIsProcessTrustedWithOptions(
                    (__bridge CFDictionaryRef)options
                );
            } else {
                trusted = AXIsProcessTrusted();
            }
            WriteJSON(@{
                @"trusted": @(trusted),
                @"prompt_requested": @(requestsAccessibility),
            });
            return 0;
        }
        if (!AXIsProcessTrusted()) {
            WriteJSON(@{
                @"found": @NO,
                @"accepted": @NO,
                @"reason": @"accessibility_permission_missing",
            });
            return 0;
        }

        NSData *inputData =
            [NSFileHandle.fileHandleWithStandardInput readDataToEndOfFile];
        NSError *jsonError = nil;
        NSDictionary *input = [NSJSONSerialization JSONObjectWithData:inputData
                                                               options:0
                                                                 error:&jsonError];
        if (![input isKindOfClass:NSDictionary.class]) {
            fprintf(
                stderr,
                "Invalid input JSON: %s\n",
                jsonError.localizedDescription.UTF8String
            );
            return 2;
        }

        NSRunningApplication *targetApplication = nil;
        for (
            NSRunningApplication *application
            in NSWorkspace.sharedWorkspace.runningApplications
        ) {
            if (
                [application.bundleIdentifier
                    isEqualToString:@"com.openai.codex"]
            ) {
                targetApplication = application;
                break;
            }
        }
        if (targetApplication == nil) {
            WriteJSON(@{
                @"found": @NO,
                @"accepted": @NO,
                @"reason": @"codex_app_not_running",
            });
            return 0;
        }

        NSDictionary *tool = [input[@"tool"] isKindOfClass:NSDictionary.class]
            ? input[@"tool"]
            : @{};
        NSString *expectedCommand =
            [tool[@"command"] isKindOfClass:NSString.class]
                ? tool[@"command"]
                : @"";
        AXUIElementRef applicationElement = AXUIElementCreateApplication(
            targetApplication.processIdentifier
        );

        NSString *command = [NSString stringWithUTF8String:argv[1]];
        NSDictionary *output;
        if ([command isEqualToString:@"inspect"]) {
            output = AXInspect(
                applicationElement,
                targetApplication,
                expectedCommand
            );
        } else if ([command isEqualToString:@"act"]) {
            NSString *requestedAction =
                [input[@"requestedAction"] isKindOfClass:NSString.class]
                    ? input[@"requestedAction"]
                    : @"";
            output = AXAct(
                applicationElement,
                targetApplication,
                expectedCommand,
                requestedAction
            );
        } else {
            fprintf(stderr, "Unknown command: %s\n", argv[1]);
            CFRelease(applicationElement);
            return 3;
        }

        WriteJSON(output);
        CFRelease(applicationElement);
    }
    return 0;
}
