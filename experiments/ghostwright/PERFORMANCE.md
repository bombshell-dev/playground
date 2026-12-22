# Ghostwright performance

## In-process theme picker

On Linux x64, a private PTY added 11–24 ms to the median time for this
short test. Most of the difference came from opening and closing the host.
Use a PTY for interactive tests where the kernel can change what the app
receives. Isolated streams are a faster choice for component tests.

| Runtime      | Transport | Open | First key to highlight | Close | Total | Total p95 |
| ------------ | --------- | ---: | ---------------------: | ----: | ----: | --------: |
| Node 24.22.0 | Streams   |  3.0 |                    4.6 |   0.6 |  23.8 |      31.3 |
| Node 24.22.0 | PTY       | 14.6 |                    5.5 |   3.7 |  41.6 |      50.2 |
| Bun 1.3.9    | Streams   | 10.6 |                    5.6 |   0.5 |  33.8 |      40.5 |
| Bun 1.3.9    | PTY       | 19.1 |                    9.7 |   5.4 |  57.3 |      68.4 |
| Deno 2.8.3   | Streams   |  3.2 |                    4.9 |   0.6 |  25.2 |      31.7 |
| Deno 2.8.3   | PTY       | 12.9 |                    5.2 |   3.6 |  36.5 |      49.7 |

Times are milliseconds. Each column gives the median except the final
column, which gives the 95th percentile. The [benchmark](scripts/benchmark-transports.ts)
runs the same 52×9 picker in both modes. It alternates order, discards four
warm-up pairs and measures 40 pairs per runtime. The total includes terminal
creation, the initial draw, two ArrowDown keys, confirmation with Enter,
screen checks and cleanup. First key measures the time from pressing
ArrowDown until the new row is bold. These are local measurements from
December 22, 2026. They exclude test runner startup.

From a built checkout in `experiments/ghostwright`, run

```sh
node --no-addons scripts/benchmark-transports.ts
bun scripts/benchmark-transports.ts
deno run --no-config --node-modules-dir=manual --allow-read --allow-env \
  --allow-run="$PWD/artifacts/pty-host-linux-x64" scripts/benchmark-transports.ts
```

Select the matching host path for other platforms.

## Historical Ghostwright performance report

Measured 2026-07-14 on macOS arm64, Bun 1.3.9, Node 22.21.1, with the bundled Darwin arm64 host and pinned `libghostty-vt` WASM. Run with:

```sh
bun experiments/ghostwright/scripts/benchmark.ts
```

| Scenario                                         | Iterations |  Median |        Range |
| ------------------------------------------------ | ---------: | ------: | -----------: |
| PTY launch, `/usr/bin/true` exit, and cleanup    |         10 | 14.1 ms | 12.4–25.3 ms |
| 1 MiB unbroken PTY output into a 120×40 viewport |          5 |  31.1 s |  30.7–31.4 s |
| Migrated Solid blackbox selection (69 tests)     |          1 |  69.7 s |   single run |
| Prototype harness, same sources and 69 tests     |          1 |  70.7 s |   single run |

Initialization and ordinary interactive launch latency are practical. The deliberately adversarial 1 MiB burst is materially slow because Darwin commonly returns many small PTY reads; REQ-039 requires every read to remain a distinct Ghostty revision boundary, and each boundary currently extracts a complete immutable styled grid through the upstream C ABI. Ghostwright does not hide this by coalescing output frames.

The accepted optimization path is the marshal-only WASM bridge allowed by REQ-035: add one bulk render-snapshot export that batches upstream render-row/cell getters without adding terminal semantics. This is not required for correctness or the interactive Solid workload, but should be implemented before treating high-throughput transcript ingestion as a performance-sensitive use case. The benchmark remains a regression report rather than an absolute v1 SLA.

Side-by-side runs produce the same 53 passes and the same 16 layout/window failures with Ghostwright and the pre-migration prototype harness against the already-modified `packages/clayterm` submodule checkout. Those failures are therefore not Ghostwright synchronization regressions; all other migrated scenarios pass through a real PTY.
