import {createHash} from 'node:crypto';

// A file is remembered as one short hash per line, never as its text: enough to follow a line through a change.

export const HASH_LEN = 6;
const PAIRS_MAX = 40_000;

const digest = (s: string): string => createHash('sha256').update(s).digest('base64url');

export const toLines = (text: string): string[] => text.replace(/\r\n/g, '\n').split('\n');

// Indentation does not count, so a block that was only indented keeps its notes.
export const hashLines = (lines: readonly string[]): string[] => {
	const memo = new Map<string, string>();
	return lines.map(l => {
		const t = l.trim();
		let h = memo.get(t);
		if (h === undefined) memo.set(t, (h = digest(t).slice(0, HASH_LEN)));
		return h;
	});
};

export const hashText = (lines: readonly string[]): string => digest(lines.join('\n')).slice(0, 22);

export const packHashes = (h: readonly string[]): string => h.join('');
export const unpackHashes = (s: string): string[] => {
	const out: string[] = [];
	for (let i = 0; i < s.length; i += HASH_LEN) out.push(s.slice(i, i + HASH_LEN));
	return out;
};

/** For each old line its line in the new text, or -1 (patience diff: lines that are unique on both sides lead). */
export function matchLines(a: readonly string[], b: readonly string[]): Int32Array {
	const map = new Int32Array(a.length).fill(-1);
	const todo: Array<[number, number, number, number]> = [[0, a.length, 0, b.length]];
	while (todo.length > 0) {
		let [a0, a1, b0, b1] = todo.pop() as [number, number, number, number];
		while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) map[a0++] = b0++;
		while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) map[--a1] = --b1;
		if (a0 === a1 || b0 === b1) continue;
		const pairs = uniquePairs(a, b, a0, a1, b0, b1);
		if (pairs.length === 0) {
			if ((a1 - a0) * (b1 - b0) <= PAIRS_MAX) longest(a, b, a0, a1, b0, b1, map);
			continue;
		}
		let pa = a0;
		let pb = b0;
		for (const [i, j] of pairs) {
			map[i] = j;
			todo.push([pa, i, pb, j]);
			pa = i + 1;
			pb = j + 1;
		}
		todo.push([pa, a1, pb, b1]);
	}
	return map;
}

function uniquePairs(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number): Array<[number, number]> {
	const once = (x: readonly string[], from: number, to: number): Map<string, number> => {
		const m = new Map<string, number>();
		for (let i = from; i < to; i++) m.set(x[i] as string, m.has(x[i] as string) ? -1 : i);
		return m;
	};
	const inB = once(b, b0, b1);
	const pairs: Array<[number, number]> = [];
	for (const [h, i] of once(a, a0, a1)) {
		const j = inB.get(h);
		if (i >= 0 && j !== undefined && j >= 0) pairs.push([i, j]);
	}
	pairs.sort((x, y) => x[0] - y[0]);
	// The longest run of pairs that keeps the order on both sides.
	const tails: number[] = [];
	const prev = new Int32Array(pairs.length).fill(-1);
	pairs.forEach(([, j], k) => {
		let lo = 0;
		let hi = tails.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if ((pairs[tails[mid] as number] as [number, number])[1] < j) lo = mid + 1;
			else hi = mid;
		}
		if (lo > 0) prev[k] = tails[lo - 1] as number;
		tails[lo] = k;
	});
	const out: Array<[number, number]> = [];
	for (let k = tails.at(-1) ?? -1; k >= 0; k = prev[k] as number) out.push(pairs[k] as [number, number]);
	return out.reverse();
}

function longest(a: readonly string[], b: readonly string[], a0: number, a1: number, b0: number, b1: number, map: Int32Array): void {
	const n = a1 - a0;
	const m = b1 - b0;
	const len = new Uint16Array((n + 1) * (m + 1));
	const at = (i: number, j: number): number => len[i * (m + 1) + j] as number;
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) len[i * (m + 1) + j] = a[a0 + i] === b[b0 + j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
	}
	for (let i = 0, j = 0; i < n && j < m; ) {
		if (a[a0 + i] === b[b0 + j]) map[a0 + i++] = b0 + j++;
		else if (at(i + 1, j) >= at(i, j + 1)) i++;
		else j++;
	}
}

const words = (s: string): string[] => s.match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu) ?? [];

/** How alike two lines are, 0 to 1, by the words they share. */
export function alike(x: string, y: string): number {
	const a = words(x);
	const b = words(y);
	if (a.length === 0 || b.length === 0) return 0;
	const count = new Map<string, number>();
	for (const w of a) count.set(w, (count.get(w) ?? 0) + 1);
	let same = 0;
	for (const w of b) {
		const n = count.get(w) ?? 0;
		if (n > 0) {
			same++;
			count.set(w, n - 1);
		}
	}
	return (2 * same) / (a.length + b.length);
}

/** The share of lines two versions have in common, blank ones left out. */
export function overlap(a: readonly string[], b: readonly string[]): number {
	const blank = hashLines([''])[0];
	const x = a.filter(h => h !== blank);
	const y = new Set(b.filter(h => h !== blank));
	if (x.length === 0 || y.size === 0) return 0;
	return x.filter(h => y.has(h)).length / Math.max(x.length, y.size);
}
