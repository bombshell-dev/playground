// Ghostty owns the surfaceless EGL context. Ask its presentation queue
// for a CPU frame because this process has no DMA-BUF consumer.
const renderer = @import("renderer.zig");
const apprt = @import("apprt.zig");
const Display = @This();

frame: ?renderer.OpenGL.ExportedFrame = null,

pub fn init(_: *apprt.Surface, _: renderer.ScreenSize) !Display {
    return .{};
}

pub fn resize(_: *Display, _: *renderer.Renderer, _: renderer.ScreenSize) !void {}

pub fn read(self: *Display, r: *renderer.Renderer, size: renderer.ScreenSize) ![]u8 {
    if (self.frame) |frame| frame.deinit();
    self.frame = r.takeFrame();
    const frame = self.frame orelse return error.NoFrame;
    if (frame != .memory) return error.UnexpectedDmaBuf;
    if (frame.memory.width != size.width or frame.memory.height != size.height) return error.FrameSizeMismatch;
    return frame.memory.pixels;
}

pub fn deinit(self: *Display) void {
    if (self.frame) |frame| frame.deinit();
}
