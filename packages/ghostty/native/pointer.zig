// The OS pointer lives outside the terminal texture. Draw a portable
// representation on the exported pixels only, never in Ghostty's cell grid.
const std = @import("std");
const z2d = @import("z2d");
const global = @import("global.zig");
const renderer = @import("renderer.zig");
const Shape = @import("terminal/main.zig").MouseShape;

const accent: z2d.Pixel = .{ .rgba = .{ .r = 68, .g = 223, .b = 255, .a = 255 } };
const ink: z2d.Pixel = .{ .rgba = .{ .r = 20, .g = 23, .b = 30, .a = 255 } };
const white: z2d.Pixel = .{ .rgba = .{ .r = 255, .g = 255, .b = 255, .a = 255 } };

scale: f64 = 1,
pressed: bool = false,
wheel_x: i64 = 0,
wheel_y: i64 = 0,

pub fn draw(self: @This(), pixels: []u8, size: renderer.Size, state: *const renderer.State) !void {
    const point = state.mouse.point orelse return;
    var frame: z2d.Surface = .{ .image_surface_rgba = .{
        .buf = @alignCast(std.mem.bytesAsSlice(z2d.pixel.RGBA, pixels)),
        .width = @intCast(size.screen.width),
        .height = @intCast(size.screen.height),
    } };
    var ctx = z2d.Context.init(global.io(), std.heap.c_allocator, &frame);
    defer ctx.deinit();
    ctx.setLineCapMode(.round);
    ctx.setLineJoinMode(.round);
    ctx.translate(
        @floatFromInt(size.padding.left + point.x * size.cell.width + size.cell.width / 2),
        @floatFromInt(size.padding.top + point.y * size.cell.height + size.cell.height / 2),
    );
    ctx.scale(self.scale, self.scale);
    const hotspot = ctx.getTransformation();
    if (self.pressed) {
        try ctx.arc(0, 0, 18, 0, 2 * std.math.pi);
        try ctx.closePath();
        ctx.setSourceToPixel(.{ .rgba = .{ .r = 12, .g = 70, .b = 84, .a = 88 } });
        try ctx.fill();
        try stroke(&ctx, ink, 5);
        try stroke(&ctx, accent, 3);
    }
    try paint(&ctx, state.terminal.mouse_shape);
    if (self.wheel_x != 0 or self.wheel_y != 0) {
        ctx.setTransformation(hotspot);
        ctx.rotate(std.math.atan2(@as(f64, @floatFromInt(self.wheel_y)), @as(f64, @floatFromInt(self.wheel_x))));
        ctx.resetPath();
        try ctx.appendSerializedPath("M15,-6L21,0L15,6M22,-6L28,0L22,6");
        try stroke(&ctx, ink, 6);
        try stroke(&ctx, accent, 3);
    }
}

// Paths use the pointer hotspot as (0, 0). A contrasting outline keeps
// narrow strokes visible on light and dark backgrounds.
fn paint(ctx: *z2d.Context, shape: Shape) !void {
    const arrow = "M0,0L0,25L6,19L11,30L16,28L11,17L20,17Z";
    const beam = "M0,-12L0,12M-6,-14C-2,-14,0,-13,0,-10C0,-13,2,-14,6,-14" ++
        "M-6,14C-2,14,0,13,0,10C0,13,2,14,6,14";
    const direction = "M-14,0L14,0M8,-6L14,0L8,6";
    const resize = direction ++ "M-8,-6L-14,0L-8,6";
    const circle = "M-11,0C-11,-15,11,-15,11,0C11,15,-11,15,-11,0Z";
    const hand = "M-3,16L-3,3C-3,-1,3,-1,3,3L3,11" ++
        "C3,7,9,7,9,11L9,12C9,9,15,9,15,13L15,14C15,11,20,12,20,16" ++
        "L20,21C20,26,17,27,17,31L0,31C0,27,-6,24,-11,17C-14,12,-8,11,-3,16Z";

    switch (shape) {
        .default => try icon(ctx, arrow, ""),
        .pointer => try icon(ctx, hand, "M3,11L3,17M9,12L9,17M15,14L15,18"),
        .text, .vertical_text => {
            if (shape == .vertical_text) ctx.rotate(std.math.pi / 2.0);
            try lines(ctx, beam);
        },
        .crosshair, .cell => try lines(ctx, "M-13,0L13,0M0,-13L0,13"),
        .move, .all_scroll => try lines(ctx, resize ++ "M0,-14L0,14M-6,-8L0,-14L6,-8M-6,8L0,14L6,8"),
        .grab, .grabbing => {
            if (shape == .grabbing) ctx.scale(1, 0.75);
            try icon(ctx, "M-9,1L-11,-9C-11,-13,-6,-13,-6,-9L-5,-4L-5,-13" ++
                "C-5,-17,1,-17,1,-13L1,-5L2,-11C3,-15,8,-14,8,-10L7,-3L9,-7" ++
                "C11,-11,15,-8,14,-5L12,6L9,13L-6,13L-15,2C-17,-2,-13,-4,-9,1Z", "");
        },
        .e_resize, .se_resize, .s_resize, .sw_resize, .w_resize, .nw_resize, .n_resize, .ne_resize => {
            const turns: f64 = switch (shape) {
                .e_resize => 0,
                .se_resize => 1,
                .s_resize => 2,
                .sw_resize => 3,
                .w_resize => 4,
                .nw_resize => 5,
                .n_resize => 6,
                .ne_resize => 7,
                else => unreachable,
            };
            ctx.rotate(turns * std.math.pi / 4);
            try lines(ctx, direction);
        },
        .row_resize, .ns_resize, .col_resize, .ew_resize, .nesw_resize, .nwse_resize => {
            ctx.rotate(switch (shape) {
                .row_resize, .ns_resize => std.math.pi / 2.0,
                .nesw_resize => -std.math.pi / 4.0,
                .nwse_resize => std.math.pi / 4.0,
                else => 0,
            });
            try lines(ctx, resize);
        },
        .wait => try icon(ctx, circle, "M0,-7L0,0L5,3"),
        .no_drop, .not_allowed => try icon(ctx, circle, "M-8,-8L8,8"),
        .zoom_in, .zoom_out => {
            try lines(ctx, "M7,7L16,16");
            try icon(ctx, circle, if (shape == .zoom_in) "M-5,0L5,0M0,-5L0,5" else "M-5,0L5,0");
        },
        .context_menu, .help, .progress, .alias, .copy => {
            try icon(ctx, arrow, "");
            ctx.translate(19, 4);
            ctx.scale(0.8, 0.8);
            try icon(ctx, circle, switch (shape) {
                .context_menu => "M-5,-4L5,-4M-5,0L5,0M-5,4L5,4",
                .help => "M-4,-3C-4,-9,6,-8,4,-3C4,0,0,-1,0,3M0,6L0,7",
                .progress => "M0,-7L0,0L5,3",
                .alias => "M-5,5L5,-5M-3,-5L5,-5L5,3",
                .copy => "M-5,0L5,0M0,-5L0,5",
                else => unreachable,
            });
        },
    }
}

fn stroke(ctx: *z2d.Context, color: z2d.Pixel, width: f64) !void {
    ctx.setSourceToPixel(color);
    ctx.setLineWidth(width);
    try ctx.stroke();
}

fn lines(ctx: *z2d.Context, path: []const u8) !void {
    ctx.resetPath();
    try ctx.appendSerializedPath(path);
    try stroke(ctx, ink, 5);
    try stroke(ctx, white, 2.5);
}

fn icon(ctx: *z2d.Context, path: []const u8, detail: []const u8) !void {
    ctx.resetPath();
    try ctx.appendSerializedPath(path);
    ctx.setSourceToPixel(white);
    try ctx.fill();
    try stroke(ctx, ink, 2);
    if (detail.len != 0) {
        ctx.resetPath();
        try ctx.appendSerializedPath(detail);
        try stroke(ctx, ink, 1.8);
    }
}
