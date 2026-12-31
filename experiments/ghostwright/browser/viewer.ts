/// <reference types="vite/client" />
/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { openDisplay, type Replay } from './player.ts';
import css from './viewer.css?inline';

/** Interactive, disposable view of one Vitest recording attachment. */
export class TerminalReplay extends HTMLElement {
	#root = this.attachShadow({ mode: 'open' });
	#controller?: AbortController;

	disconnectedCallback(): void {
		this.#controller?.abort();
	}

	async load(source: string): Promise<void> {
		this.#controller?.abort();
		const controller = (this.#controller = new AbortController());
		const { signal } = controller;
		this.removeAttribute('ready');
		this.#root.textContent = 'Opening terminal…';
		const fail = (error: unknown): void => {
			if (signal.aborted) return;
			controller.abort();
			this.removeAttribute('ready');
			this.#root.textContent = 'Browser replay unavailable. Use the downloadable replay below.';
			console.error(error);
		};
		try {
			const replay: Replay = await (await fetch(source, { signal })).json();
			const canvas = document.createElement('canvas');
			const display = await openDisplay(canvas, replay);
			if (signal.aborted) return display.dispose();
			let timer = 0;
			signal.addEventListener('abort', () => {
				cancelAnimationFrame(timer);
				display.dispose();
			});
			this.#root.innerHTML = `<style>${css}</style>
        <h2></h2>
        <div class="trace">
        <aside aria-label="Recorded draws">
          <div class="columns"><span>Draw</span><span>Time</span><span>Output</span></div>
          <nav></nav>
        </aside>
        <section aria-label="Ghostwright replay">
          <header><strong>ghostty-web</strong><span></span>
            <label><input type="checkbox" checked>Kitty layer</label>
            <select aria-label="Magnification">
              <option value="1">1×</option><option value="2">2×</option><option value="3">3×</option><option value="4">4×</option>
            </select>
          </header>
          <main></main>
          <footer>
            <button aria-label="Previous frame">◀</button>
            <button class="play">Play</button>
            <button aria-label="Next frame">▶</button>
            <input type="range" aria-label="Frame" min="0" step="1">
            <output></output>
          </footer>
        </section>
        </div>`;
			this.#root.querySelector('h2')!.textContent = replay.title ?? 'Terminal';
			this.#root.querySelector('main')!.append(canvas);
			const [prev, play, next] = this.#root.querySelectorAll('button');
			const [kitty, slider] = this.#root.querySelectorAll('input');
			const info = this.#root.querySelector('header span')!;
			const position = this.#root.querySelector('output')!;
			const zoom = this.#root.querySelector('select')!;
			const { frames } = display;
			const last = frames.length - 1;
			this.#root.querySelector('label')!.hidden = !replay.overlays.some(Boolean);
			slider.max = String(last);
			slider.disabled = last === 0;
			play.disabled = frames[last].timestamp === frames[0].timestamp;
			zoom.value = replay.recording.viewport.widthPixels < 240 ? '2' : '1';
			const list = this.#root.querySelector('nav')!;
			let previous = 0;
			let selected: HTMLButtonElement | undefined;
			const draws = frames.map(({ eventCount, timestamp }, i) => {
				const row = document.createElement('button');
				const changes = replay.recording.events.slice(previous, eventCount);
				previous = eventCount;
				let bytes = 0;
				const actions: string[] = [];
				for (const event of changes) {
					if (event.kind === 'output') bytes += atob(event.base64).length;
					else actions.push(event.kind);
				}
				if (bytes) actions.push(`${bytes.toLocaleString()} B`);
				const summary = actions.join(', ') || 'Held';
				for (const label of [String(i + 1), `${Math.round(timestamp)} ms`, summary]) {
					const cell = document.createElement('span');
					cell.textContent = label;
					row.append(cell);
				}
				row.title = summary;
				row.addEventListener('click', () => step(i));
				list.append(row);
				return row;
			});
			const stop = (): void => {
				cancelAnimationFrame(timer);
				timer = 0;
				play.textContent = 'Play';
			};
			const show = (i: number): void => {
				const magnification = Number(zoom.value);
				const { columns, rows, cellWidth, cellHeight } = display.show(i, {
					graphics: kitty.checked,
					scale: magnification * globalThis.devicePixelRatio,
				});
				canvas.style.width = columns * cellWidth * magnification + 'px';
				canvas.style.height = rows * cellHeight * magnification + 'px';
				selected?.removeAttribute('aria-current');
				selected = draws[i];
				selected.setAttribute('aria-current', 'step');
				if (
					selected.offsetTop < list.scrollTop ||
					selected.offsetTop + selected.offsetHeight > list.scrollTop + list.clientHeight
				) {
					list.scrollTop = selected.offsetTop - list.clientHeight / 2;
				}
				slider.valueAsNumber = i;
				prev.disabled = i === 0;
				next.disabled = i === last;
				info.textContent = `${columns}×${rows} · ${cellWidth}×${cellHeight} px cells`;
				position.textContent = `${i + 1} / ${frames.length} · ${Math.round(
					frames[i].timestamp,
				)} ms`;
				if (i === last) stop();
			};
			const step = (i: number): void => {
				stop();
				try {
					show(Math.min(last, Math.max(0, i)));
				} catch (error) {
					fail(error);
				}
			};
			const repaint = (): void => {
				try {
					show(slider.valueAsNumber);
				} catch (error) {
					fail(error);
				}
			};
			const watchDensity = (): void => {
				const query = matchMedia(`(resolution: ${globalThis.devicePixelRatio}dppx)`);
				query.addEventListener(
					'change',
					() => {
						repaint();
						watchDensity();
					},
					{ once: true, signal },
				);
			};
			watchDensity();
			zoom.addEventListener('change', repaint);
			kitty.addEventListener('change', repaint);
			slider.addEventListener('input', () => step(slider.valueAsNumber));
			prev.addEventListener('click', () => step(slider.valueAsNumber - 1));
			next.addEventListener('click', () => step(slider.valueAsNumber + 1));
			play.addEventListener('click', () => {
				if (timer) return stop();
				if (slider.valueAsNumber === last) step(0);
				if (signal.aborted) return;
				play.textContent = 'Pause';
				const start = performance.now() - frames[slider.valueAsNumber].timestamp;
				function tick(now: number): void {
					try {
						let i = slider.valueAsNumber;
						while (i < last && frames[i + 1].timestamp <= now - start) i++;
						if (i !== slider.valueAsNumber) show(i);
						if (i < last) timer = requestAnimationFrame(tick);
					} catch (error) {
						fail(error);
					}
				}
				timer = requestAnimationFrame(tick);
			});
			this.closest('dialog')?.addEventListener(
				'keydown',
				(event) => {
					if (event.composedPath()[0] === slider || event.composedPath()[0] === zoom) return;
					if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
					event.preventDefault();
					step(slider.valueAsNumber + (event.key === 'ArrowLeft' ? -1 : 1));
				},
				{ signal },
			);
			show(last);
			this.setAttribute('ready', '');
		} catch (error) {
			fail(error);
		}
	}
}

customElements.define('ghostwright-replay', TerminalReplay);
