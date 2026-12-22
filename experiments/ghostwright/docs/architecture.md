# Architecture

All four connection options share Ghostty's VT engine, observation history, recordings and queries.

| Connection                                                   | App runs in   | Input and resize                                         |
| ------------------------------------------------------------ | ------------- | -------------------------------------------------------- |
| `createEmulator()`                                           | No app        | Direct VT output and emulator resize                     |
| `createTerminal({ transport: streams() })`                   | Test process  | Isolated streams and a local resize event                |
| `createTerminal()` or `createTerminal({ transport: pty() })` | Test process  | Kernel PTY and a local resize event on Linux and macOS   |
| `launchTerminal({ command })`                                | Child process | Controlling PTY, foreground process group and OS signals |

For either in-process connection, the app reads `appIO.input`, writes
`appIO.output` and stops on `appIO.signal` or input EOF. The test starts
the app with `terminal.run()` and waits for visible output. A PTY write
acknowledges bytes accepted by the kernel. The app may read them later.

```text
Test runner / coding agent
          │
          ▼
Ghostwright public API
  ├── scoped async / Effection lifecycle
  ├── actions and action receipts
  ├── locators and assertions
  ├── snapshots and revisions
  └── traces and diagnostics
          │
          ├──────────────────────────────┐
          ▼                              ▼
libghostty-vt WASM                 native PTY host
  ├── VT parser                      ├── openpty
  ├── primary/alternate screen       ├── fork + exec
  ├── cells, styles, cursor           ├── session + controlling TTY
  ├── terminal modes                  ├── process group
  ├── key/mouse/paste encoders        ├── resize + signals
  └── terminal effects                └── wait, drain, cleanup
          ▲                              │
          └──── ordered PTY bytes ◄──────┘
                                             │
                                             ▼
                                      application under test
```

A launched application sees terminal file descriptors, line discipline, dimensions, signals and input bytes.

## Responsibility boundary

### Private PTY for an in-process app

`pty()` describes the default transport. It starts no processes during test discovery.
`createTerminal` opens a private pair after the backend and extensions are
ready. Each terminal owns its pair, even when two tests reuse the same
transport.

The same [Rust host](../native/pty-host-rust/src/pty.rs) handles both
`createTerminal()` and `launchTerminal()`. For an in-process app it keeps
both descriptors. The test runner keeps its own stdin, stdout and controlling
terminal. No native addon or direct device access is required.

```text
keyboard → master → kernel line discipline → slave → appIO.input
screen   ← master ← kernel output processing ← slave ← appIO.output
```

`input.setRawMode(true)` disables echo and line buffering while preserving
output newline processing, just like Node. Switching it
off restores the settings saved when the pair opened. On resize Ghostwright
updates the emulator, changes the kernel window size, then updates
`output.columns` and `output.rows` and emits a local resize event.

The application uses Node-compatible streams with no native file descriptors.
As with Node stdin, calling `input.resume()` before attaching a reader can
discard input. The isolated `streams()` adapter buffers those early bytes.
Closing the terminal aborts the app, stops new input and sends EOF. The
connection gives the app one second to finish cleanup and drain its final
output. Cleanup errors reach the owner through `close()`. If the deadline
expires, Ghostwright destroys the transport and reports `GW_IN_PROCESS_CLEANUP`.

### Direct emulator

`createEmulator()` sends VT bytes straight to the shared output parser. The
caller can inspect cells synchronously, including inside a capture. There is
no input transport, so replies to terminal queries are discarded.

### Native PTY host

The host performs only OS-facing work that `wasm32-freestanding` cannot perform:

- Create the PTY master/slave
- Create a session and controlling terminal
- Establish the application process group
- Execute a command and argument array
- Forward opaque PTY bytes
- Apply `TIOCSWINSZ`
- Send administrative signals
- Report direct-child exit separately from PTY EOF
- Drain output and terminate owned descendants
- Reap the child and acknowledge cleanup

It does not parse VT sequences, maintain cells, encode input, or evaluate assertions.

`native/pty-host-rust` is the sole implementation. It uses `nix`, `minicbor`, and `thiserror`, without Tokio. Nonblocking queues keep control commands responsive when a child stops reading or a client stops consuming output. Rust ownership includes a process-killing fallback when protocol failure prevents normal cleanup.

### Ghostty WASM

Every session owns a separate `WebAssembly.Instance` and Ghostty terminal handle. The immutable compiled `WebAssembly.Module` may be cached, but mutable terminal state is never shared.

Ghostty is the sole authority for:

- Parsing application output
- Primary and alternate buffers
- Cursor and modes
- Graphemes, wide cells, styles, selection, and hyperlinks
- Key, focus, mouse, and paste encoding
- Terminal query responses and effects

JavaScript does not interpret terminal control sequences. It extracts only registered description OSC messages before forwarding ordinary bytes to Ghostty.

## Backend boundary

`CreateBackend` is `(options: BackendOptions) => Operation<TerminalBackend>`.
The default `createGhosttyBackend` acquires the existing Ghostty WASM engine as
an Effection resource and releases it with its scope, including late acquisition
and initialization failure. Its returned functions close over that instance and
reject use after release. The async session bridge owns a child scope, inheriting
the Effection caller when present, and explicitly closes it after transport drain.
The factory is explicit per session; there is no global backend registry.

`write` and `resize` return one `BackendUpdate`: a detached screen snapshot and
terminal effects. These operations, input encoding, and reads cannot suspend.
That keeps each ordinary byte segment and its resulting screen atomic relative
to registered OSC boundaries. Effects are values; session-owned queues deliver
PTY responses without blocking parsing. Session clocks and revision numbering
remain above the emulator boundary.

Live PTY sessions, local appIO sessions and replay consume the same contract.
The backend owns VT semantics; the shared output pipeline owns metadata pairing
and freshness. Replay consumes snapshots but does not deliver terminal effects.
Trace identity checks reject a different emulator/version before processing
recorded output. Existing Ghostty traces retain their artifact hash check.

## Session resource tree

```text
launchTerminal / withTerminal scope
├── Ghostty WASM instance
├── render state and input encoders
├── PTY-host subprocess
│   └── application process group
├── framed command writer
├── sidecar event reader
├── output → Ghostty pump
├── effect → PTY command queue
├── revision/history publisher
├── process/EOF watcher
└── trace sink
```

Leaving the callback normally, throwing, or cancelling enters the same idempotent cleanup path. Operations after closure fail rather than reviving resources.

## Sidecar protocol

JavaScript and the PTY host communicate over host stdin/stdout using version 2 of the GWPT binary protocol. Host stderr is crash diagnostics only.

A 20-byte little-endian header contains:

- Magic `GWPT`
- Protocol version
- Frame kind
- Sender-local sequence
- Correlation sequence
- Payload length

Control messages use deterministic CBOR. The four data frames `WRITE`, `OUTPUT`, `APP_WRITE` and `APP_INPUT` carry up to 64 KiB of raw bytes each. Limits are enforced before allocation/action.

Commands include handshake, spawn, write, cancel-write, resize, signal, and close. Events include output, process exit, PTY EOF, acknowledgement, and structured error.

For a private PTY, `OPEN` replaces `SPAWN`. Each `APP_READ` requests one
chunk from the slave. The host stops reading when the app stops requesting
input. The Writable sends one `APP_WRITE` at a time and the host resumes
partial writes when the slave becomes writable. `SET_RAW` takes a boolean.
At a capture boundary Ghostwright waits for queued writes, then sends
`FLUSH`. The host drains readable master bytes before acknowledging the
request. A full queue of 1,024 pending flushes returns `GW_BACKPRESSURE`.
Applications may still produce more output after processing input.

The private PTY has a five-second deadline for `HELLO` and `OPEN`. After
startup the app can pause in a debugger or delay reading input without
losing the terminal. Host exit rejects pending requests. Capture cancellation
can interrupt a blocked write, and closing the terminal bounds application
cleanup and PTY release to one second. Launched commands keep their
configured host command deadline.

The spawn barrier establishes and reports trusted PID/process-group information before application code can create descendants. Exec confirmation completes the public spawn operation.

The host bounds queued PTY input at 4 MiB / 1,024 writes and protocol output at 8 MiB. It pauses PTY reads above 4 MiB of queued protocol output. Close and cancel-write commands can overtake blocked PTY input. Input completion acknowledges bytes accepted by the PTY, not application processing. Interrupted native writes report `GW_WRITE_INTERRUPTED` and their partial `bytesWritten` count. Cancellation removes only the unwritten remainder. Client disappearance triggers process cleanup; final protocol flushing has a one-second bound.

## Output and effects

For each PTY-host output frame:

1. Record raw offset and frame sequence.
2. Split ordinary bytes and registered description OSC messages in stream order.
3. Write each ordinary segment once to Ghostty and publish its screen observation.
4. Decode each description with a pure extension decoder.
5. Validate its frame sequence and pair it with the preceding immutable screen.
6. Copy synchronous terminal effects out of callbacks.
7. Queue PTY responses with user actions without blocking output parsing.

Live sessions and replay share this pipeline. See [Scoped observations and assertions](scoped-execution.md) for the query, matcher, and capture layers.

Ghostty callbacks never re-enter terminal write.

Configured effects include PTY response, bell, title, working directory, enquiry, XTVERSION, size, color scheme, device attributes, and isolated clipboard writes.

### Observing a live session

Extensions can subscribe to `onOutput` to receive their own copy of each
ordinary byte segment before the emulator processes it. Registered OSC
descriptions stay with their decoder. A segment can include sensitive text
and terminal controls, span only part of an escape sequence, or produce
no new frame. Use `onFrame` for the resulting snapshots.

`onAction` reports a mouse move as `{ kind: 'move', column, row }` after
locator resolution. The coordinates are zero-based. Both streams and PTYs
report the position even when mouse tracking is off and the application
receives zero bytes. With tracking enabled, the same move produces one
observer event and the terminal still sends its normal mouse report.

### Display recordings

The recorder stores the producing backend's name and version. For Ghostty
the version identifies the WASM bytes by SHA-256. Portable replay accepts
a different backend. Set `requireMatchingBackend: true` to reject a missing
or different identity before processing events. Full trace replay always
checks the backend. Use `trace.toRecording()` to extract a bounded display
recording from the result of `replayTrace()`.

`createRecorder()` subscribes to ordinary output, pointer actions and resizes. The resulting recording is JSON data. The event array defines order,
including ties in elapsed milliseconds. A move carries the complete modifier
state for that position. Omitted modifiers are released. Command/Super works
for display-only hover when the app has mouse reporting disabled. Standard
terminal mouse reports cannot encode that modifier.

A replay frame pairs the latest screen with the last pointer action. Each
`move`, `down`, `up` or `wheel` records its own resolved cell, even when the
app receives zero bytes. Clicks consist of a press and release, drags include
movement between them, and a wheel event carries signed row and column deltas.
A resize that removes the cell clears the position. A held button remains
down until release, even if the pointer moves back into view. Wheel feedback
lasts for one event. Replay never sends input
or terminal replies. Keystrokes and application state stay out of the recording.

Ghostty starts with `screen.pointer.shape` set to `text`. Repeating that
shape in an OSC 22 request leaves the screen unchanged. A shape change publishes a revision with no repainted rows and leaves visual
settlement alone. The optional native renderer draws the overlay on its
exported pixels. The host can apply its own overrides, such as a hand over
a URL, which are outside the recorded application state.

An optional `frames` array in version 1 records the application clock
independently of capture latency. Each `markFrame(timestamp)` stores a
nondecreasing elapsed time in milliseconds and the number of display events
consumed at that draw. Event count zero selects the initial blank screen.
Multiple marks may refer to the same event count. Multiple writes can form
one draw. Mark every draw you want to present, including the last one.
Unmarked trailing events remain in the raw recording. `replayRecording`
always replays the events. `presentationFrames` from `ghostwright/viewer`
selects marked draws when available and otherwise selects each event.
The HTML viewer bounds the serialized screen and image data to 32 MiB.

A recorder belongs to one session. Snapshots are detached, immutable prefixes.
The recorder retains up to 4 MiB of output, 10,000 events and 10,000 marks. Beyond that,
`snapshot()` fails explicitly and the live terminal continues running. A trace
can be projected into the same format after OSC filtering. Only extensions with
an OSC decoder need to be supplied to trace replay. Raw traces can still
contain application input and private metadata.

## Snapshots and revisions

Backends decode a `BackendScreen` with the grid, modes and other terminal state.
Live sessions and replay use the same comparison to assign sequence numbers
and visual change timestamps. The initial snapshot has sequence zero. Observable output, resize, and reset changes produce monotonic `ScreenRevision` records containing:

- Cause and source frame
- Monotonic timestamp
- Changed rows
- Visual-change flag
- Immutable resulting snapshot

Adjacent revisions structurally reuse unchanged rows. History and raw output are bounded and oldest data is evicted explicitly.

Visual convergence compares visible cells/styles, cursor, active buffer, and viewport. Nonvisual effects do not restart settlement.

## PTY read boundaries

The PTY host emits one output frame for each successful OS read, up to 64 KiB. JavaScript processes frames serially and does not debounce or coalesce them.

The kernel may combine application writes before the host reads. Without a registered description boundary, Ghostwright cannot recover a state overwritten inside one kernel-coalesced read. It does not manufacture per-byte/parser-action revisions. A revision is a terminal-state boundary, not a claim that a user saw a separate pixel-rendered frame.

## Process lifecycle

Direct-child exit and PTY EOF are distinct. Ghostwright continues processing output after direct exit. If a descendant retains the PTY beyond the drain deadline, it is treated as session-owned and terminated without replacing the direct child's original exit result.

Cleanup stages are:

1. PTY hangup / `SIGHUP` grace
2. `SIGTERM` grace
3. `SIGKILL` if still alive
4. Direct-child reap
5. Channel and WASM resource release

A wedged host-command timeout force-terminates the sidecar and attempts a validated process-group fallback from JavaScript.

## Deterministic profile

Sessions use:

- `TERM=xterm-ghostty`
- Package-local compiled terminfo
- `COLORTERM=truecolor`
- `TERM_PROGRAM=ghostwright`
- Package version identity
- Dark color scheme
- 10×20 pixel cells by default
- 80×24 default viewport
- 10,000 rows maximum scrollback

Choose a grid (`columns`, `rows`) or a pixel area (`widthPixels`, `heightPixels`).
Both accept `cellWidth` and `cellHeight` in whole pixels. A grid sets the window
to the exact size of its cells. A pixel area fits as many complete cells as
possible and must fit at least one. The PTY keeps the full pixel area. Spare
pixels sit outside the grid on the right and bottom.

Ghostwright gives libghostty the grid and cell dimensions for
[size reports](https://github.com/ghostty-org/ghostty/blob/58deb5fb92503433c9da25047f9e7932b0ef1a2c/src/terminal/size_report.zig#L34-L79),
Kitty placements and mouse encoding. Resizes keep each omitted cell dimension.
Traces and recordings store the grid, pixel area and cell dimensions so replay
can distinguish spare pixels from larger cells.

Explicit overrides of profile-owned environment keys are rejected. Other explicit environment values overlay inherited values.

## Generated artifacts

A local build includes the host for the current machine. Release verification requires all declared hosts. The package includes the WASM module, native binaries, compiled terminfo, and a manifest with checksums.

Maintainers use pinned Zig for upstream Ghostty WASM and Cargo plus the target linker for the Rust host.

Artifact metadata pins source commit, toolchains, build flags, protocol/binding versions, ABI layouts, and checksums. Independent verification checks files without rebuilding them.

## Operation composition

Keyboard execution has an explicit capability boundary in `src/operations.ts`.
`KeyboardOperations` is the port contract. `createKeyboardOperations` accepts a
driver and an ordered list of typed middleware; callers receive the composed
facade. Each middleware receives the original argument tuple and a `next`
continuation with the same result type. The first entry is outermost.

The session adapter implements this contract using the existing PTY action
machinery. Encoding, command serialization, action receipts, and shutdown guards
remain in the session. Middleware can surround an operation's execution and
cleanup, but the raw driver is not exposed by the resulting execution capability.
Middleware is trusted application code: forwarding twice performs two actions;
there is no implicit retry or exactly-once enforcement.

`TerminalProgram<T>` is a function from `ExecutionOperations` to `Operation<T>`.
`AsyncExecution.execute` executes a program in its owned scope; the Effection
facade's `execute` invokes the same program in the caller's current scope. Both use
the same composed keyboard operations. Native keyboard calls no longer travel
through the Promise facade, so middleware can resolve the caller's Effection
context. The driver combines current-operation cancellation with owner
cancellation, including interruption of blocked PTY writes.

`captureProgram(options, body)` wraps a continuation with the existing capture
kernel. Recording subscribes before the body starts; completion still requires
both the condition and the body, and the deadline bounds both. Capture-local
keyboard middleware is appended inside inherited middleware and passed to nested
captures. It does not modify the parent. Escaped child capabilities reject calls
after the capture closes, and cleanup registered with `ensure` completes before cancellation
returns. The existing callback capture APIs use the same inheritance rules.

This first boundary covers keyboard operations and capture programs. Mouse,
process, query, and graphics APIs retain their existing adapters. Driver injection
is explicit; no scope-global port registry or experimental Effection API is needed.

## Scope ownership and cancellation

Native `withTerminal` creates an explicit `scoped` boundary. Delegating to a
resource with `yield*` alone shares the caller's scope; it does not delimit the
session lifetime. On success, failure, or halt, the session now drains and closes
before control returns to the outer operation. `useSession` remains a lower-level
resource whose lifetime intentionally belongs to the acquiring scope.

| Boundary                                                           | Context and lifetime                                                                                                                                                  |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Native keyboard operation / program                                | Child of the invoking scope; inherits current context and also observes terminal-owner cancellation.                                                                  |
| Native Promise facade (queries, mouse, process, history, graphics) | Creates an invocation-local executor, so its async tasks belong to the caller's subtree instead of being siblings under the terminal owner.                           |
| Async terminal methods                                             | Explicitly execute in the terminal/capture owner scope. A foreign Effection caller's context does not cross a Promise call automatically.                             |
| Capture                                                            | Owns observation subscriptions, timers, callback tasks, and child capabilities. Local middleware is an explicit inherited list, not a dynamic Effection API registry. |
| Backend scope                                                      | Explicit async bridge with an optional native parent for inherited context. The session keeps it alive through PTY output drain and explicitly awaits its release.    |

`useAbortSignal` is itself a resource. Its abortion follows cleanup registration
order, so cleanup must not assume that every signal is already aborted when it
starts. Native Promise bridges pass an invocation signal to actual cancellable
work. Cancelling only the Effection `call` would abandon the Promise while its
subscriptions, timers, or input remained active. Screen queries, mouse
actions, revision collection, and process-exit timeouts release their waits on
abort as well. Synchronous snapshots remain evidence values and do not acquire
new scopes.

Middleware functions and `composeOperation` do not capture a `Scope`. Explicit
owner binding exists only at the async facade; native invocation preserves the
caller's context. Concurrent callers can shadow context values without affecting
each other, and operation resources release before the action returns.

For asynchronous middleware release, use `yield* ensure(function* () { ... })`.
Effection 4.2 has characterized limitations around yielding `finally`: a halt
arriving while a finally block is already yielding can skip its remaining work,
and a yielding delegated finally can resume its caller after halt. Ghostwright
does not claim to repair arbitrary user generators. Its framework-owned resource
finalizers enter cleanup when their suspended resource is released; synchronous
capture unsubscribe/stop paths do not yield. The ownership tests gate `ensure`
cleanup and verify that repeated disposal and shutdown during an already-running
release wait for completion.
