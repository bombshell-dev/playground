const std = @import("std");
const ghostty = @import("src/build/main.zig");

pub fn build(b: *std.Build) !void {
    const cfg = try ghostty.Config.init(b, .{
        .app = @import("build.zig.zon").version,
        .lib = "1.1.0", // Overridden by -Dlib-version-string from ghostty.lock.json.
    });
    const deps = try ghostty.SharedDeps.init(b, &cfg);
    // Ghostty selects the embedded runtime for a library artifact.
    const lib = b.addLibrary(.{
        .name = "offscreen",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/offscreen.zig"),
            .target = cfg.target,
            .optimize = cfg.optimize,
            .link_libc = true,
        }),
        .use_llvm = true,
    });
    _ = try deps.add(lib);
    const main = b.createModule(.{ .target = cfg.target, .optimize = cfg.optimize, .link_libc = true });
    const exe = b.addExecutable(.{ .name = "offscreen", .root_module = main, .use_llvm = true });
    main.linkLibrary(lib);
    main.addCSourceFile(.{ .file = b.path("main.c") });
    if (cfg.target.result.os.tag == .macos) {
        try @import("apple_sdk").addPaths(b, exe);
        main.addCSourceFile(.{ .file = b.path("surface.m"), .flags = &.{"-fno-objc-arc"} });
        inline for (.{ "AppKit", "Metal", "QuartzCore", "IOSurface", "CoreGraphics" }) |framework| main.linkFramework(framework, .{});
    } else {
        main.addIncludePath(b.path("vendor/glad/include"));
        main.addCSourceFiles(.{ .files = &.{ "vendor/glad/src/gl.c", "vendor/glad/src/glad_egl.c" } });
        main.linkSystemLibrary("EGL", .{});
    }
    b.installArtifact(exe);
}
