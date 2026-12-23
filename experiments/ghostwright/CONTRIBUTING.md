# Working on Ghostwright

Run these commands from `experiments/ghostwright` after installing the Playground workspace dependencies. The examples run entirely within this checkout.

## Try the packaged example

Follow the [quickstart](README.md#run-your-first-test) for the latest public
preview. To test a specific CI run, download its `ghostwright-preview`
artifact and extract it into an empty directory. With Node 24, run

```sh
npm install -D ./ghostwright.tgz
node --test first-test.mjs runtime-smoke.mjs
```

GitHub Actions builds the Apple Silicon and Intel PTY hosts on macOS.
The Linux x64 runner cross-compiles the Linux ARM64 host with Rust's
`rust-lld`, builds the x64 host and shared WASM engine, then runs
`pnpm verify:release` to check all four hosts before packing one archive.

Fresh Linux ARM64, Windows and macOS runners install that exact archive
without a repository checkout. All runners test the readline example, mouse
input, styled queries, resize and recording replay. Both Linux and macOS
architectures also run the default private PTY and launch commands. Windows
tests the explicit streams transport and checks that the default raises
`GW_UNSUPPORTED_PLATFORM` until there is a ConPTY host.

CI builds [the native renderer](../../packages/ghostty) on Apple Silicon,
Intel Mac and Linux x64 runners. The Linux job packs all three executables
in one optional archive. Each platform installs it outside the workspace and
checks Kitty graphics, replay and the Vitest matcher. Mac runners without a
display-capable Metal device check the installed executable's signature and
startup error and report the skipped pixel check in the job summary.

After building the core preview and native renderer locally, run
`bash ../../packages/ghostty/pack-preview.sh` to test a single-platform archive.
CI uses `--release` to require all three executables and their license files.

## Publish a GitHub preview

In **Actions → Ghostwright → Run workflow**, select the default branch
and check **Publish this build**. Pull requests and unchecked runs only
produce temporary Actions artifacts.

After every platform passes, the publishing job uploads `ghostwright.tgz`
and `ghostwright-ghostty.tgz` to two GitHub prereleases.
`ghostwright-<full commit SHA>` pins both archives for reproducible installs.
`ghostwright-preview` follows the most recently published build. Release notes
link to the test run and include pinned install commands and both SHA-256
digests. A retry refuses to overwrite a pinned archive with different bytes.

## Build from source

Use Linux or macOS for a full source build. Install Bun, pnpm, Git, tar, ncurses `tic`, Cargo, a platform linker, and the Zig version in [ghostty.lock.json](ghostty.lock.json). Linux builds use the matching Rust musl target. Set `GHOSTWRIGHT_RUST_TARGET` to select an explicit Rust target.

```sh
bun run setup
pnpm build
```

Setup fetches the pinned Ghostty commit and builds the WASM emulator in a temporary export. It also builds the Rust PTY host, compiles terminfo, updates local checksums, and verifies them. The package build generates ESM and declaration files. Rebuild before running an example directly because examples import the public package.

The same Rust executable backs private PTYs and launched commands. To rebuild it and run the in-process PTY checks with Node 24, run

```sh
bun run build:host:rust
bun run update:manifest
pnpm verify:artifacts
pnpm build
pnpm test:local-pty
```

## Updating libghostty-vt

The library has its own [release tags](https://github.com/ghostty-org/ghostty/tags)
named `vt-X.Y.Z`. Ghostwright uses `vt-1.1.0`. Pin the tag’s commit, library
version and required Zig version together in `ghostty.lock.json`. Keep the
Ghostwright workflow on the same Zig version. A shallow fetch by commit has
no release tag, so the build passes the library version explicitly.

Check the upstream `src/terminal/c/abi/wasm32-freestanding.json` against the
binding and update the required exports, layouts and enum values. The
[Kitty patch](patches/0001-freestanding-kitty-direct-only.patch) enables
direct images on freestanding WASM and rejects file and shared-memory
transports. Recheck it against the new source and update its SHA-256.
Run setup, the checks below, and the [optional native replay tests](../../packages/ghostty/README.md).
The native renderer uses the same commit and depends on internal Zig APIs.

## Run the checks

```sh
pnpm test
pnpm typecheck
pnpm test:host
node test/runtime-smoke.mjs
```

The test suite builds the package, runs Bun tests and examples, and checks positive and negative assertions in Jest and Vitest. The interactive examples need Bash and vi.

To try just the two introductory examples, run `bun test examples/in-process/theme.test.ts examples/async/simple-cli.test.ts`.

## Install a local build in another project

After setup, run `pnpm pack:preview` with Node 24 on your PATH. This
verifies the artifacts, builds the package and tests a fresh install
outside the workspace. Copy the files from `.cache/preview/` to a new
directory and run the [packaged example](#try-the-packaged-example).

A local build includes the host for your machine. The verifier checks executable formats and architectures, checksums, protocol markers, WASM exports, ABI layouts and graphics capability. `pnpm verify:release` additionally requires every target listed in the lockfile. Run the host contract and runtime smoke test on each target to check behavior.

Keep `dist/`, `artifacts/`, `.cache/` and Rust `target/` out of Git. Commit the manifest with changes to the pinned build. Check the bundled [Ghostty notice](licenses/ghostty.txt) against the pinned source when updating Ghostty.

The [host comparison](HOST-COMPARISON.md) and [performance report](PERFORMANCE.md) document earlier measurements.
