# Recording Ghostwright tests

This private Playground package records the terminal cells a Vitest test
sees. Give each recorded test a unique name within its package and use a
fixed viewport.

```ts
import { demoRecording } from '@playground/recordings';
import { createTerminal } from 'ghostwright';
import { expect, test } from 'vitest';

test('record a terminal redraw', async () => {
	await using terminal = await createTerminal({
		viewport: { columns: 40, rows: 10 },
		extensions: [demoRecording('signin')],
	});
	const { appIO, screen } = terminal;

	appIO.output.write('\x1b[?1049hReady');
	await screen.findByText('Ready');
	appIO.output.write('\x1b[HWelcome');
	expect((await screen.findByText('Welcome')).text()).toBe('Welcome');
});
```

Install [agg](https://github.com/asciinema/agg) and run the test with
`GHOSTWRIGHT_RECORD=gif`. Closing the terminal writes `signin.cast` and
`signin.gif` under `.ghostwright/recordings/` in the test package. Without
that variable, the recorder does nothing.

The recorder keeps distinct, nonblank frames from the alternate screen.
Playback gives each redraw time on screen without slowing the test. If an
assertion fails after the first draw, Vitest marks that test's replay for
the PR comment.

## Opt a demo into CI

Add `<package-directory>/signin` to `RECORDINGS` in the
[Ghostwright workflow](../../.github/workflows/ghostwright.yml). Run the
package's tests with recording enabled before the collection step.
The same list controls artifact collection, export checks and PR comments.

Use fictional data. Anyone can see text rendered in the recording.
The Actions artifact lasts 14 days. Failed GIFs for same-repository PRs
stay public under `refs/ghostwright/recordings`, outside normal branch
fetches. Fork PRs keep the Actions summary and artifact.
