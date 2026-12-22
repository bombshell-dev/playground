import { ArtifactStore } from './artifacts.ts';
import type { Recording } from './recording.ts';
import { PROTOCOL_VERSION } from '../pty/protocol.ts';
import type { BackendIdentity } from '../backend.ts';
import { PACKAGE_VERSION, readManifest } from '../assets.ts';
import { mkdir, writeFile } from 'node:fs/promises';
// oxlint-disable-next-line no-restricted-imports -- path module needed for path resolution
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import type {
	ProcessStatus,
	ResolvedViewport,
	ScreenSnapshot,
	TerminalLaunchOptions,
} from '../types.ts';
import { TraceWriteError } from '../errors.ts';
import { currentRuntime } from '../profile.ts';

type TraceOptions = Omit<Partial<TerminalLaunchOptions>, 'viewport'> & {
	viewport: Required<ResolvedViewport>;
};

export const TRACE_SCHEMA_VERSION = 2;
export interface TraceEvent {
	schemaVersion: typeof TRACE_SCHEMA_VERSION;
	sequence: number;
	timestamp: number;
	type: string;
	[key: string]: unknown;
}
/** Records terminal events and optionally persists trace artifacts on failure. */
export class SessionTrace {
	readonly backend: BackendIdentity;
	readonly failedClips = new WeakMap<object, Recording>();
	#events: TraceEvent[] = [];
	#seq = 0;
	readonly started = performance.now();
	readonly raw: Uint8Array[] = [];
	readonly options: TraceOptions;
	readonly policy: 'off' | 'retain-on-failure' | 'on';
	readonly directory: string;
	readonly artifacts?: ArtifactStore;
	constructor(params: {
		backend: BackendIdentity;
		options: TraceOptions;
		policy: 'off' | 'retain-on-failure' | 'on';
		directory: string;
	}) {
		this.backend = params.backend;
		this.options = params.options;
		this.policy = params.policy;
		this.directory = params.directory;
		const { artifacts, trace, name } = params.options;
		if (artifacts) {
			const root =
				typeof trace === 'object' && trace.directory ? trace.directory : artifacts.directory;
			this.artifacts = new ArtifactStore(
				{
					...artifacts,
					directory: resolve(root ?? '.ghostwright', name ?? 'session'),
					retention: this.policy,
				},
				'traces',
			);
		}
		this.add('session-start');
	}
	now(): number {
		return performance.now() - this.started;
	}
	events(): TraceEvent[] {
		return [...this.#events];
	}
	add(type: string, data: Record<string, unknown> = {}): void {
		if (this.policy === 'off') return;
		this.#events.push({
			schemaVersion: TRACE_SCHEMA_VERSION,
			sequence: ++this.#seq,
			timestamp: this.now(),
			type,
			...data,
		});
		if (this.#events.length > 10000) this.#events.shift();
	}
	output(bytes: Uint8Array, frameSequence: number): void {
		if (this.policy === 'off') return;
		const offset = this.raw.reduce((n, b) => n + b.length, 0);
		this.raw.push(bytes.slice());
		this.add('output', {
			frameSequence,
			raw: { offset, length: bytes.length, direction: 'from-pty' },
		});
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- input needs bytes, action sequence, and redaction flag
	input(bytes: Uint8Array, actionSequence: number, redacted = false): void {
		if (this.policy === 'off') return;
		if (redacted) {
			this.add('input', { actionSequence, redacted: true, length: bytes.length });
			return;
		}
		const offset = this.raw.reduce((total, part) => total + part.length, 0);
		this.raw.push(bytes.slice());
		this.add('input', {
			actionSequence,
			raw: { offset, length: bytes.length, direction: 'to-pty' },
		});
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- persist needs error, snapshot, and status for artifact writing
	async persist(
		error: unknown,
		snapshot: ScreenSnapshot,
		status: ProcessStatus,
		failed = true,
	): Promise<string | undefined> {
		if (this.policy === 'off') return undefined;
		try {
			const name = (this.options.name ?? 'session').replace(/[^a-zA-Z0-9_.-]/g, '-').slice(0, 60),
				dir = this.artifacts
					? resolve(this.artifacts.root, failed ? 'last-failure' : 'latest')
					: resolve(
							this.directory,
							`${name}-${Date.now()}-${process.pid}-${randomBytes(3).toString('hex')}`,
						);
			if (!this.artifacts) await mkdir(dir, { recursive: true, mode: 0o700 });
			const { viewport } = this.options;
			const lock = await readManifest(),
				target = `${process.platform}-${process.arch}`,
				hostArtifact = lock.artifacts[`artifacts/pty-host-${target}`],
				redactedIndexes =
					typeof this.options.trace === 'object'
						? new Set(this.options.trace.redactArgumentIndexes ?? [])
						: new Set<number>(),
				metadata = {
					schemaVersion: TRACE_SCHEMA_VERSION,
					sessionName: name,
					startedAt: new Date().toISOString(),
					runtime: currentRuntime(),
					platform: { os: process.platform, arch: process.arch },
					ghostwrightVersion: PACKAGE_VERSION,
					backend: this.backend,
					ptyHost:
						hostArtifact && this.options.command
							? { protocolVersion: PROTOCOL_VERSION, target, sha256: hostArtifact.sha256 }
							: undefined,
					profile: {
						term: 'xterm-ghostty',
						cellWidth: viewport.cellWidth,
						cellHeight: viewport.cellHeight,
						viewport,
					},
					extensions:
						this.options.extensions
							?.filter((extension) => extension.osc)
							.map((extension) => extension.id) ?? [],
					graphics: this.options.graphics,
					command: this.options.command,
					args: (this.options.args ?? []).map((argument, index) =>
						redactedIndexes.has(index) ? '<redacted>' : argument,
					),
					cwd: this.options.cwd,
					explicitEnvironmentKeys: Object.keys(this.options.env ?? {}),
					redactedEnvironmentKeys: Object.keys(this.options.env ?? {}).filter((k) =>
						/(password|passwd|secret|token|api[-_]?key|private[-_]?key|credential|auth)/i.test(k),
					),
				};
			const screen = snapshot.lines.map((l) => l.text).join('\n'),
				tens = Array.from({ length: snapshot.viewport.columns }, (_, column) =>
					column % 10 === 0 ? String(Math.floor(column / 10) % 10) : ' ',
				).join(''),
				ones = Array.from({ length: snapshot.viewport.columns }, (_, column) =>
					String(column % 10),
				).join(''),
				finalScreen = `viewport: ${snapshot.viewport.columns}x${snapshot.viewport.rows}\ncursor: (${snapshot.cursor.column},${snapshot.cursor.row}) visible=${snapshot.cursor.visible}\nbuffer: ${snapshot.activeBuffer}\n    ${tens}\n    ${ones}\n${snapshot.lines
					.map((line) => `${String(line.row).padStart(3)} |${line.text}|`)
					.join('\n')}\n`;
			const failure = `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n\nviewport: ${snapshot.viewport.columns}x${snapshot.viewport.rows}\ncursor: (${snapshot.cursor.column},${snapshot.cursor.row}) visible=${snapshot.cursor.visible}\nbuffer: ${snapshot.activeBuffer}\nprocess: ${JSON.stringify(status)}\nartifact path: ${dir}\n\n${screen}\n`;
			const clip = error instanceof Object ? this.failedClips.get(error) : undefined;
			const files = {
				...(clip && { 'recording.json': JSON.stringify(clip) }),
				'metadata.json': JSON.stringify(metadata, null, 2),
				'trace.jsonl': this.#events.map((e) => JSON.stringify(e)).join('\n') + '\n',
				'output.bin': Buffer.concat(this.raw.map((b) => Buffer.from(b))),
				'final-screen.txt': finalScreen,
				'failure.txt': failure,
			};
			if (this.artifacts) return await this.artifacts.save(files, failed);
			await Promise.all(
				Object.entries(files).map(([filename, content]) =>
					writeFile(resolve(dir, filename), content, { mode: 0o600 }),
				),
			);
			return dir;
		} catch (cause) {
			throw new TraceWriteError(`Unable to write Ghostwright trace artifacts`, { cause });
		}
	}
}
