import {alike, hashLines, hashText, matchLines, overlap, packHashes, unpackHashes} from './lines.js';

// Where a note stands. A record keeps the last versions of its file (line hashes) with each note's line in them, so
// a switch between branches comes back to a version already known. A line is followed from a known version to a new one;
// a note whose line is gone is lost there, never moved to a guess.

export const VERSIONS_MAX = 12;
export const LOST = -1;
const NEAR = 3;
const ALIKE_MIN = 0.6;
// A line this short ("}", "return;") says nothing about its place on its own.
const TELLING = 8;
const BLANK = hashLines([''])[0];

export type Anchor = {text: string; before: string[]; after: string[]};
// below: the note stands under the line (the end of the file).
export type Note = {id: string; text: string; at: string; by?: string; anchor: Anchor; below?: true};
export type Version = {hash: string; lines: string; at: Record<string, number>};
export type FileRecord = {paths: string[]; notes: Note[]; versions: Version[]};

export function anchorOf(lines: readonly string[], line: number, hashes: readonly string[] = hashLines(lines)): Anchor {
	return {
		text: (lines[line] ?? '').trim(),
		before: hashes.slice(Math.max(0, line - NEAR), line),
		after: hashes.slice(line + 1, line + 1 + NEAR),
	};
}

function follow(from: readonly string[], to: readonly string[], lines: readonly string[], line: number, text: string, map: Int32Array): number {
	const direct = map[line] ?? LOST;
	if (direct >= 0) {
		// A lone "}" matches any other: it counts only next to a line that was matched too.
		const beside = (d: number): boolean => from[line + d] !== undefined && from[line + d] !== BLANK && map[line + d] === direct + d;
		return text.length >= TELLING || beside(-1) || beside(1) ? direct : LOST;
	}
	// The line itself changed: look for its new wording among the lines that took the place of its block.
	let p = line - 1;
	while (p >= 0 && (map[p] as number) < 0) p--;
	let q = line + 1;
	while (q < from.length && (map[q] as number) < 0) q++;
	const lo = p < 0 ? 0 : (map[p] as number) + 1;
	const hi = q >= from.length ? to.length : (map[q] as number);
	let best = LOST;
	let score = 0;
	let tie = false;
	for (let i = lo; i < hi; i++) {
		const s = alike(text, lines[i] as string);
		if (s > score) [best, score, tie] = [i, s, false];
		else if (s === score) tie = true;
	}
	return score >= ALIKE_MIN && !tie ? best : LOST;
}

// The same line elsewhere: a function that moved, or a version too far from any known one.
function search(anchor: Anchor, lines: readonly string[], hashes: readonly string[]): number {
	const hits: Array<{line: number; score: number}> = [];
	lines.forEach((l, i) => {
		if (l.trim() !== anchor.text) return;
		const b = hashes.slice(Math.max(0, i - NEAR), i);
		const a = hashes.slice(i + 1, i + 1 + NEAR);
		let score = 0;
		for (let k = 1; k <= NEAR; k++) {
			if (anchor.before.at(-k) !== undefined && anchor.before.at(-k) === b.at(-k)) score++;
			if (anchor.after[k - 1] !== undefined && anchor.after[k - 1] === a[k - 1]) score++;
		}
		hits.push({line: i, score});
	});
	hits.sort((x, y) => y.score - x.score);
	const [first, second] = hits;
	if (!first) return LOST;
	if (!second) return anchor.text.length >= TELLING || first.score >= 2 ? first.line : LOST;
	return first.score >= 2 && first.score > second.score ? first.line : LOST;
}

export type Resolved = {version: Version; changed: boolean};

/** The version of `lines` in the record, made when it is new; every note of the record gets a line in it or is lost. */
export function resolve(rec: FileRecord, lines: readonly string[]): Resolved {
	const hash = hashText(lines);
	let version = rec.versions.find(v => v.hash === hash);
	let changed = false;
	const hashes = hashLines(lines);
	if (!version) {
		version = {hash, lines: packHashes(hashes), at: {}};
		changed = true;
	}
	const known = rec.versions.filter(v => v !== version).reverse();
	const maps = new Map<Version, {from: string[]; map: Int32Array}>();
	for (const note of rec.notes) {
		if (version.at[note.id] !== undefined) continue;
		let line = LOST;
		const base = known.find(v => (v.at[note.id] ?? LOST) >= 0);
		if (base) {
			let m = maps.get(base);
			if (!m) {
				const from = unpackHashes(base.lines);
				maps.set(base, (m = {from, map: matchLines(from, hashes)}));
			}
			line = follow(m.from, hashes, lines, base.at[note.id] as number, note.anchor.text, m.map);
		}
		if (line === LOST) line = search(note.anchor, lines, hashes);
		version.at[note.id] = line;
		changed = true;
	}
	// The version in use goes last, so the ones dropped are the longest unused.
	if (rec.versions.at(-1) !== version) {
		rec.versions = [...rec.versions.filter(v => v !== version), version];
		changed = true;
	}
	if (rec.versions.length > VERSIONS_MAX) rec.versions = rec.versions.slice(-VERSIONS_MAX);
	return {version, changed};
}

export const RENAME_MIN = 0.6;
export const likeness = (rec: FileRecord, lines: readonly string[]): number => {
	const h = hashLines(lines);
	return Math.max(0, ...rec.versions.map(v => overlap(unpackHashes(v.lines), h)));
};
