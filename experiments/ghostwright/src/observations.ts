import { GhostwrightError } from './errors.ts';
import type { ScreenSnapshot } from './types.ts';

interface ObservationBase {
	readonly sequence: number;
	readonly timestamp: number;
	readonly screen: ScreenSnapshot;
	/** Descriptions paired with this screen at this observation boundary. */
	readonly extensions: Readonly<Record<string, ExtensionSnapshot>>;
}
export interface ScreenObservation extends ObservationBase {
	readonly kind: 'screen';
}
interface Description {
	readonly kind: 'extension';
	readonly extensionId: string;
	readonly protocolFrame: number;
	readonly description: unknown;
}
interface InvalidDescription {
	readonly kind: 'extension-error';
	readonly extensionId: string;
	readonly error: Error;
}
export type ExtensionSnapshot = Description | InvalidDescription;
export type Observation =
	| ScreenObservation
	| (ObservationBase & { readonly kind: 'extension'; readonly extensionId: string })
	| (ObservationBase & { readonly kind: 'extension-error'; readonly extensionId: string });

const noExtensions = Object.freeze({});

/** Look up evidence without consulting live session state or inheriting object properties. */
export function extensionAt(observation: Observation, id: string): ExtensionSnapshot | undefined {
	const { extensions } = observation;
	return Object.hasOwn(extensions, id) ? extensions[id] : undefined;
}

/** Descriptions cross an ownership boundary here. Never retain mutable producer state. */
export function immutable<T>(value: T): T {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		if (ArrayBuffer.isView(value))
			throw new GhostwrightError({
				code: 'GW_EXTENSION_DATA',
				message: 'Descriptions must contain immutable data, not typed arrays',
			});
		Object.freeze(value);
		for (const child of Object.values(value)) immutable(child);
	}
	return value;
}

/** Session-owned ordering. Active captures own their retention, independently of screen history. */
export class Observations {
	#sequence = 0;
	#latest: Observation;
	#listeners = new Set<(observation: Observation) => void>();
	constructor(screen: ScreenSnapshot) {
		this.#latest = Object.freeze({
			kind: 'screen',
			sequence: 0,
			extensions: noExtensions,
			timestamp: performance.now(),
			screen,
		});
	}
	current(): Observation {
		return this.#latest;
	}
	subscribe(listener: (observation: Observation) => void): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}
	#evidence(screen: ScreenSnapshot): Readonly<Record<string, ExtensionSnapshot>> {
		return this.#latest.screen.sequence === screen.sequence
			? this.#latest.extensions
			: noExtensions;
	}
	screen(screen: ScreenSnapshot): ScreenObservation {
		const observation: ScreenObservation = Object.freeze({
			kind: 'screen',
			extensions: this.#evidence(screen),
			sequence: ++this.#sequence,
			timestamp: performance.now(),
			screen,
		});
		this.#publish(observation);
		return observation;
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- publication fixes protocol identity and paired evidence
	describe(
		extensionId: string,
		protocolFrame: number,
		description: unknown,
		screen: ScreenSnapshot,
	): Observation {
		return this.#commit(screen, {
			kind: 'extension',
			extensionId,
			protocolFrame,
			description: immutable(structuredClone(description)),
		});
	}
	// oxlint-disable-next-line bombshell-dev/max-params -- invalid evidence still retains its identity and screen
	invalid(extensionId: string, error: Error, screen: ScreenSnapshot): void {
		this.#commit(screen, { kind: 'extension-error', extensionId, error });
	}
	#commit(screen: ScreenSnapshot, update: ExtensionSnapshot): Observation {
		// Share immutable payloads, never previous observations or their entire histories.
		Object.freeze(update);
		const observation: Observation = {
			kind: update.kind,
			extensionId: update.extensionId,
			sequence: ++this.#sequence,
			timestamp: performance.now(),
			screen,
			extensions: Object.freeze({ ...this.#evidence(screen), [update.extensionId]: update }),
		};
		Object.freeze(observation);
		this.#publish(observation);
		return observation;
	}
	#publish(observation: Observation): void {
		this.#latest = observation;
		// oxlint-disable-next-line unicorn/no-useless-spread -- listeners may subscribe or unsubscribe while dispatching
		for (const listener of [...this.#listeners]) listener(observation);
	}
}
