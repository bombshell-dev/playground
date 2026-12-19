const std = @import("std");
const objc = @import("objc");
const macos = @import("macos");
const renderer = @import("renderer.zig");
const apprt = @import("apprt.zig");
const Display = @This();
const alloc = std.heap.c_allocator;

extern fn headless_view(f64, f64) ?*anyopaque;
extern fn read_surface(?*anyopaque, [*]u8, u32, u32) c_int;

pool: objc.Object,
view: objc.Object,
pixels: []u8 = &.{},

pub fn init(surface: *apprt.Surface, size: renderer.ScreenSize) !Display {
    const pool = objc.getClass("NSAutoreleasePool").?.msgSend(objc.Object, "new", .{});
    errdefer pool.msgSend(void, "drain", .{});
    const raw = headless_view(@floatFromInt(size.width), @floatFromInt(size.height)) orelse return error.MissingView;
    const view = objc.Object.fromId(raw);
    surface.platform = .{ .macos = .{ .nsview = view } };
    surface.content_scale = .{ .x = 1, .y = 1 };
    return .{ .pool = pool, .view = view };
}

pub fn setBounds(_: *Display, r: *renderer.Renderer, size: renderer.ScreenSize) void {
    r.api.layer.layer.setProperty("bounds", macos.graphics.Rect{
        .origin = .{ .x = 0, .y = 0 },
        .size = .{ .width = @floatFromInt(size.width), .height = @floatFromInt(size.height) },
    });
}

pub fn resize(self: *Display, r: *renderer.Renderer, size: renderer.ScreenSize) !void {
    self.setBounds(r, size);
}

pub fn read(self: *Display, r: *renderer.Renderer, size: renderer.ScreenSize) ![]u8 {
    self.pixels = try alloc.realloc(self.pixels, size.width * size.height * 4);
    if (read_surface(r.api.layer.layer.value, self.pixels.ptr, size.width, size.height) != 0) return error.CaptureFailed;
    return self.pixels;
}

pub fn deinit(self: *Display) void {
    alloc.free(self.pixels);
    self.view.release();
    self.pool.msgSend(void, "drain", .{});
}
