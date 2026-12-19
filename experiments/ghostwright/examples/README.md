# Ghostwright examples

Every example imports Ghostwright through its public entry points. From a [built checkout](../CONTRIBUTING.md), run one file with Bun or run all examples with `pnpm test:examples`.

## Start with streams

```sh
bun test examples/in-process/theme.test.ts
```

The [theme picker](in-process/theme.ts) accepts ordinary Node streams. Its [test](in-process/theme.test.ts) follows the highlight across three rows, confirms the selection, and reads the result.

## Drive a real command

| Journey                                        | Async                                                | Effection                                                |
| ---------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| Answer a POSIX shell prompt                    | [simple-cli](async/simple-cli.test.ts)               | [simple-cli](effection/simple-cli.test.ts)               |
| Open a file and quit vi                        | [agent-closes-vi](async/agent-closes-vi.test.ts)     | [agent-closes-vi](effection/agent-closes-vi.test.ts)     |
| Check that Bash’s screen survives a vi session | [bash-vi-roundtrip](async/bash-vi-roundtrip.test.ts) | [bash-vi-roundtrip](effection/bash-vi-roundtrip.test.ts) |

The shell examples explicitly launch `/bin/sh` or Bash. The vi tests use an isolated temporary home directory and a fixture marker to avoid depending on user configuration or a particular welcome screen.
