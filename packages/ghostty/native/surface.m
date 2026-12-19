#import <AppKit/AppKit.h>
#import <IOSurface/IOSurface.h>
#import <QuartzCore/QuartzCore.h>

void *headless_view(double width, double height) {
    if (![NSThread isMainThread]) return NULL;
    NSView *view = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
    if (view.window) {
        [view release];
        return NULL;
    }
    return view;
}

// drawFrame(true) has presented this IOSurface synchronously. The backing
// store is padded BGRA in Display P3. Return tightly packed sRGB RGBA.
int read_surface(void *layer, uint8_t *rgba, uint32_t width, uint32_t height) {
    IOSurfaceRef source = (IOSurfaceRef)((CALayer *)layer).contents;
    if (!source || IOSurfaceGetWidth(source) != width || IOSurfaceGetHeight(source) != height)
        return 1;
    if (IOSurfaceLock(source, kIOSurfaceLockReadOnly, NULL)) return 2;
    CGColorSpaceRef p3 = CGColorSpaceCreateWithName(kCGColorSpaceDisplayP3);
    CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    CGContextRef src = CGBitmapContextCreate(IOSurfaceGetBaseAddress(source), width, height,
        8, IOSurfaceGetBytesPerRow(source), p3, kCGBitmapByteOrder32Little | kCGImageAlphaPremultipliedFirst);
    CGImageRef image = src ? CGBitmapContextCreateImage(src) : NULL;
    CGContextRef dst = CGBitmapContextCreate(rgba, width, height, 8, width * 4,
        srgb, kCGBitmapByteOrder32Big | kCGImageAlphaPremultipliedLast);
    int result = 3;
    if (image && dst) {
        CGContextSetBlendMode(dst, kCGBlendModeCopy);
        CGContextDrawImage(dst, CGRectMake(0, 0, width, height), image);
        result = 0;
    }
    if (dst) CGContextRelease(dst);
    if (image) CGImageRelease(image);
    if (src) CGContextRelease(src);
    CGColorSpaceRelease(p3);
    CGColorSpaceRelease(srgb);
    IOSurfaceUnlock(source, kIOSurfaceLockReadOnly, NULL);
    return result;
}
