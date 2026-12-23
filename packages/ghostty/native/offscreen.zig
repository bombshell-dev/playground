// Compiled inside a clean export of the Ghostty revision in ghostty.lock.json.
const std = @import("std");
const Pointer = @import("pointer.zig");
const global = @import("global.zig");
const font = @import("font/main.zig");
const renderer = @import("renderer.zig");
const terminal = @import("terminal/main.zig");
const config = @import("config.zig");
const input = @import("input.zig");
const apprt = @import("apprt.zig");
const darwin = @import("builtin").os.tag == .macos;
const Display = if (darwin) @import("metal_capture.zig") else @import("mesa_capture.zig");
const alloc = std.heap.c_allocator;

const Viewport = struct { columns: u16, rows: u16 };
const Recording = struct {
    version: u8,
    viewport: Viewport,
    events: []const Event,
    frames: []const struct { eventCount: usize } = &.{},
};
const Event = struct {
    kind: enum { output, resize, move, down, up, wheel },
    deltaRows: i64 = 0,
    deltaColumns: i64 = 0,
    base64: ?[]const u8 = null,
    viewport: ?Viewport = null,
    column: ?u16 = null,
    row: ?u16 = null,
    shift: bool = false,
    control: bool = false,
    alt: bool = false,
    super: bool = false,
};

extern fn write_frame(data: [*]const u8, len: usize) bool;

// Ghostty's macOS signpost initialization looks up a public root function for dladdr.
pub export fn render(argv: [*][*:0]u8, all_frames: bool, pointer: bool, scale: u32, input_bytes: [*]const u8, len: usize) c_int {
    run(argv, all_frames, pointer, scale, input_bytes[0..len]) catch |err| {
        std.debug.print("Ghostty replay failed: {s}\n", .{@errorName(err)});
        return 1;
    };
    return 0;
}

fn wakeup(_: ?*anyopaque) callconv(.c) void {}

fn dimensions(v: Viewport, cell: renderer.CellSize, scale: u32) !renderer.Size {
    if (v.columns == 0 or v.rows == 0 or v.columns > 512 or v.rows > 256)
        return error.InvalidViewport;
    const w = cell.width * v.columns + 40 * scale;
    const h = cell.height * v.rows + 24 * scale;
    if (w > 8192 or h > 8192 or w * h > 16 * 1024 * 1024) return error.FrameTooLarge;
    return .{ .cell = cell, .screen = .{ .width = w, .height = h }, .padding = .{ .left = 20 * scale, .right = 20 * scale, .top = 12 * scale, .bottom = 12 * scale } };
}

fn resizeTerminal(term: *terminal.Terminal, v: Viewport, cell: renderer.CellSize) !void {
    try term.resize(alloc, .{
        .cols = v.columns,
        .rows = v.rows,
        .cell_size_px = .{ .width = cell.width, .height = cell.height },
    });
}

fn run(argv: [*][*:0]u8, all_frames: bool, pointer: bool, scale: u32, bytes: []const u8) !void {
    var n: usize = 0;
    while (std.c.environ[n] != null) : (n += 1) {}
    try global.init(.{ .c = .{
        .argc = 1,
        .argv = argv,
        .environ = .{ .block = .{ .slice = std.c.environ[0..n :null] } },
    } });
    defer global.deinit();
    const parsed = try std.json.parseFromSlice(Recording, alloc, bytes, .{ .ignore_unknown_fields = true });
    defer parsed.deinit();
    const recording = parsed.value;
    if (recording.version != 1) return error.UnsupportedVersion;

    var cfg = try config.Config.default(alloc);
    defer cfg.deinit();
    cfg.@"window-vsync" = false;
    var grids = try font.SharedGridSet.init(alloc);
    defer grids.deinit();
    var fc = try font.SharedGridSet.DerivedConfig.init(alloc, &cfg);
    defer fc.deinit();
    const key, const grid = try grids.ref(&fc, .{ .points = 24 * @as(f32, @floatFromInt(scale)) });
    defer grids.deref(key);
    const cell = grid.cellSize();
    var size = try dimensions(recording.viewport, cell, scale);
    // The embedded runtime uses a view only on macOS. No PTY, application
    // event loop or background renderer thread is started by this process.
    var surface: apprt.Surface = undefined;
    var display = try Display.init(&surface, size.screen);
    defer display.deinit();
    var app: apprt.App = undefined;
    app.opts.userdata = null;
    app.opts.wakeup = wakeup;
    var queue: @import("App.zig").Mailbox.Queue = .{};
    var core_surface: @import("Surface.zig") = undefined;
    var thread: renderer.Thread = undefined;
    const device = try renderer.Device.init(alloc, .{});
    defer device.deinit(alloc);
    var r = try renderer.Renderer.init(alloc, .{
        .device = device,
        .config = try renderer.Renderer.DerivedConfig.init(alloc, &cfg),
        .font_grid = grid,
        .rt_surface = &surface,
        .thread = &thread,
        .surface_mailbox = .{ .surface = &core_surface, .app = .{ .mailbox = &queue, .rt_app = &app } },
        .size = size,
    });
    defer r.deinit();
    try r.threadEnter(&surface);
    defer r.threadExit();
    if (darwin) {
        display.setBounds(&r, size.screen);
    } else {
        r.setPresentationHealth(.unhealthy);
        r.setScreenSize(size);
    }

    var term = try terminal.Terminal.init(global.io(), alloc, .{
        .cols = recording.viewport.columns,
        .rows = recording.viewport.rows,
        .default_cursor_blink = true,
        .colors = .{
            .background = .init(cfg.background.toTerminalRGB()),
            .foreground = .init(cfg.foreground.toTerminalRGB()),
            .cursor = .unset,
            .palette = .default,
        },
    });
    defer term.deinit(alloc);
    // Kitty placements need pixel geometry before the first output byte.
    try resizeTerminal(&term, recording.viewport, cell);
    var stream = term.vtStream();
    defer stream.deinit();
    var mutex: std.Io.Mutex = .init;
    var state: renderer.State = .{ .mutex = &mutex, .terminal = &term };
    var overlay: Pointer = .{ .scale = @floatFromInt(scale) };
    // Consume every write, but read back pixels only once per requested state.
    var marks = recording.frames;
    for (0..recording.events.len + 1) |count| {
        const marked = marks.len > 0 and marks[0].eventCount == count;
        const present = if (!all_frames) count == recording.events.len else if (recording.frames.len == 0) count > 0 else marked;
        if (present) {
            try capture(&r, &state, &display, size, if (pointer) overlay else null);
            // No window event loop consumes OpenGL redraw notifications here.
            while (queue.pop(global.io()) != null) {}
        }
        while (marks.len > 0 and marks[0].eventCount == count) marks = marks[1..];
        if (count == recording.events.len) break;
        const event = recording.events[count];
        overlay.wheel_x = 0;
        overlay.wheel_y = 0;
        switch (event.kind) {
            .output => {
                const data = event.base64 orelse return error.MissingOutput;
                const decoder = std.base64.standard.Decoder;
                const chunk = try alloc.alloc(u8, try decoder.calcSizeForSlice(data));
                defer alloc.free(chunk);
                try decoder.decode(chunk, data);
                stream.nextSlice(chunk);
            },
            .resize => {
                const v = event.viewport orelse return error.MissingViewport;
                size = try dimensions(v, cell, scale);
                try resizeTerminal(&term, v, cell);
                try display.resize(&r, size.screen);
                r.setScreenSize(size);
                if (state.mouse.point) |p| {
                    if (p.x >= v.columns or p.y >= v.rows) state.mouse.point = null;
                }
            },
            .move, .down, .up, .wheel => {
                try move(&state, event);
                if (event.kind == .down) overlay.pressed = true;
                if (event.kind == .up) overlay.pressed = false;
                if (event.kind == .wheel) {
                    overlay.wheel_x = std.math.sign(event.deltaColumns);
                    overlay.wheel_y = std.math.sign(event.deltaRows);
                }
            },
        }
    }
    if (all_frames and marks.len > 0) return error.InvalidFrame;
}

// Like Surface.modsChanged and Surface's OSC 8 hover handling. A motion
// with no terminal output can still invalidate cached rows.
fn move(state: *renderer.State, event: Event) !void {
    const x = event.column orelse return error.MissingColumn;
    const y = event.row orelse return error.MissingRow;
    if (x >= state.terminal.cols or y >= state.terminal.rows) return error.InvalidPointer;
    const mods: input.Mods = .{ .ctrl = event.control, .shift = event.shift, .alt = event.alt, .super = event.super };
    if (!state.mouse.mods.equal(mods)) {
        state.mouse.mods = mods;
        state.terminal.flags.dirty.clear = true;
    }
    if (state.mouse.point == null or state.mouse.point.?.x != x or state.mouse.point.?.y != y) {
        state.mouse.point = .{ .x = x, .y = y };
        state.terminal.screens.active.dirty.hyperlink_hover = true;
    }
}

fn capture(r: *renderer.Renderer, state: *renderer.State, display: *Display, size: renderer.Size, pointer: ?Pointer) !void {
    try r.updateFrame(state, false);
    try r.drawFrame(true);
    if (r.health.load(.seq_cst) != .healthy) return error.UnhealthyFrame;
    const pixels = try display.read(r, size.screen);
    if (pointer) |overlay| try overlay.draw(pixels, size, state);
    const header = [2]u32{ size.screen.width, size.screen.height };
    if (!write_frame(std.mem.asBytes(&header), @sizeOf(@TypeOf(header))) or
        !write_frame(pixels.ptr, pixels.len)) return error.WriteFailed;
}
