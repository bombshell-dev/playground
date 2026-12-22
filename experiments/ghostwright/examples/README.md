# Ghostwright examples

Every example imports Ghostwright through its public entry points. From a [built checkout](../CONTRIBUTING.md), run one file with Bun or run all examples with `pnpm test:examples`.

## Run the same picker with streams and a PTY

```sh
bun test examples/in-process/theme.test.ts
```

The [theme picker](in-process/theme.ts) accepts ordinary Node streams. Its
[test](in-process/theme.test.ts) runs once with isolated streams and once
with a private PTY. Both runs check the selection before Enter. The PTY
case needs the local host on Linux or macOS. Use only `streams()` on Windows.

## Capture an interaction

From `experiments/ghostwright`, run the capture examples together.

```sh
pnpm build
bun test examples/capture
```

Start with the [theme picker test](capture/theme.test.ts). It wraps two key presses in
`terminal.capture()`, waits for the confirmation to settle, and reads the keys from
`clip.io`. The [failure example](capture/failure.test.ts) leaves out Enter and
checks that the failed capture still shows the selected theme.

| Example                                                | What to inspect                                                                                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| [Replay the keyboard](capture/keys.test.ts)            | Click either Down key to see which theme it selected. Toggle Keys to hide the overlay.                                               |
| [Drag after a resize](capture/drag.test.ts)            | The drop target moves when the terminal narrows. The gesture remains visible in the log even when the app receives zero mouse bytes. |
| [Animate a volume slider](capture/animation.test.ts)   | Read the knob's column from the screen at the start, midpoint and end of a 500 ms animation.                                         |
| [Redact a paste with Effection](capture/paste.test.ts) | The shell receives the token. The capture keeps the Enter bytes and omits the token.                                                 |
| [Drop a PNG over a PTY](capture/kitty/drop.test.ts)    | Compare the receiver's digest and the image reconstructed from the captured writes with the original PNG.                            |

Open `.ghostwright/volume-slider/latest/replay.html` to scrub through 33
draws. Run the test again and refresh the same file. The slider uses
[automatic artifact rotation](../docs/scoped-execution.md#keep-a-replay-open-while-iterating).
Under `.ghostwright/examples/`, open `keys.html` for the keyboard replay,
`missing-enter.html` to inspect the failed query handled inside the test
or `drop.io.json` for the
bidirectional protocol exchange. The log contains the full image because the test
opts into `input: 'bytes'`. Use synthetic data when saving input. Application
output and separate PTY traces can also contain secrets.

The picker, paste and drop examples require a local PTY host on Linux or macOS.
The [drop driver](capture/kitty/drop.ts) plays the terminal side of
[Kitty's OSC 72 protocol](https://sw.kovidgoyal.net/kitty/dnd-protocol/) against
a [small receiver](capture/kitty/receiver.ts). The fixture is a
[Ghostty screenshot of the theme picker](capture/kitty/lagoon.png). The test
runs headlessly without a desktop, an installed Kitty terminal or a native
renderer. The driver handles a single PNG copy and lives entirely in the example.

See [scoped capture](../docs/scoped-execution.md) for timing, limits and input privacy.

## Drive a real command

| Journey                                        | Async                                                | Effection                                                |
| ---------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| Answer a POSIX shell prompt                    | [simple-cli](async/simple-cli.test.ts)               | [simple-cli](effection/simple-cli.test.ts)               |
| Open a file and quit vi                        | [agent-closes-vi](async/agent-closes-vi.test.ts)     | [agent-closes-vi](effection/agent-closes-vi.test.ts)     |
| Check that Bash’s screen survives a vi session | [bash-vi-roundtrip](async/bash-vi-roundtrip.test.ts) | [bash-vi-roundtrip](effection/bash-vi-roundtrip.test.ts) |

The shell examples explicitly launch `/bin/sh` or Bash. The vi tests use an isolated temporary home directory and a fixture marker to avoid depending on user configuration or a particular welcome screen.
