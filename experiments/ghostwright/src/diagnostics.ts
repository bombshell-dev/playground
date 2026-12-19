import { StrictLocatorError } from './errors.ts';
import type { RegionInspection } from './inspection.ts';
import type { Rect, ScreenSnapshot } from './types.ts';

/** Keep coordinates in the same zero-based convention as screen and mouse APIs. */
export function describeBounds({ column, row, width, height }: Rect): string {
	return `row ${row}, column ${column} (${width}×${height})`;
}

/** Use the same ambiguity rule for queries, input targets and capture conditions. */
export function uniqueRegion(
	{ source, diagnostics }: { source: string; diagnostics?: () => string },
	matches: readonly RegionInspection[],
): RegionInspection | undefined {
	if (matches.length <= 1) return matches[0];
	const candidates = matches.slice(0, 5).map(({ bounds }) => `  ${describeBounds(bounds)}`);
	if (matches.length > candidates.length)
		candidates.push(`  … and ${matches.length - candidates.length} more`);
	throw new StrictLocatorError(
		[
			`${source} matched ${matches.length} regions`,
			...candidates,
			'Narrow the search or use locator.nth(index) when order matters.',
		].join('\n') + (diagnostics ? diagnostics() : `\n${describeScreen(matches[0]!.screen)}`),
	);
}

/** Compact failure output for test runners. Trace files retain the complete grid. */
export function describeScreen({ viewport, cursor, lines }: ScreenSnapshot): string {
	const position = cursor.visible ? `row ${cursor.row}, column ${cursor.column}` : 'hidden';
	const heading = `Screen ${viewport.columns}×${viewport.rows} · cursor ${position}`;
	const content = lines.filter((line) => line.text.trim().length > 0);
	if (!content.length) return `${heading}\n  (blank)`;
	const digits = String(content.at(-1)!.row).length;
	const excerpt = content.length > 16 ? [...content.slice(0, 8), ...content.slice(-8)] : content;
	const rows = excerpt.map(({ row, text }) => {
		const characters = Array.from(text.trimEnd());
		const preview =
			characters.length > 160 ? `${characters.slice(0, 160).join('')}…` : characters.join('');
		return `${String(row).padStart(digits)} │ ${preview}`;
	});
	if (excerpt.length < content.length) rows.splice(8, 0, `… ${content.length - 16} rows omitted …`);
	return [heading, ...rows].join('\n');
}
