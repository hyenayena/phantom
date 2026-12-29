import {constants} from 'node:fs';
import {access as reach, open} from 'node:fs/promises';
import path from 'node:path';
import type {Logger} from '../../../src/api.js';
import {anchorOf, type FileRecord, likeness, LOST, type Note, RENAME_MIN, resolve, type Version} from './anchor.js';
import type {ProjectAccess} from './deps/project.js';
import {hashLines, toLines} from './lines.js';
import {noopLog} from './deps/host.js';
import {bare, cleanText, isProse, MARK, row, type Split, split, type Taken} from './marker.js';
import {type Place, placeOf} from './places.js';
import {createStore, type ProjectNotes, type Store} from './store.js';

export const FILE_MAX = 2 * 1024 * 1024;
const LOST_SHOWN = 10;

export type NotesDeps = {
	dataDir: string;
	access: () => Promise<ProjectAccess | undefined>;
	log?: Logger;
	now?: () => Date;
};

/** What an accepted write did: the text now in the file, what it took the place of (an edit), and the line it starts on when known. */
export type Written = {text: string; taken: readonly Taken[]; old?: string; original?: string; at?: number; by?: string};
export type Saved = {id: string; line: number};

export type NoteInfo = {project: string; paths: string[]; id: string; text: string; at: string; by?: string; lastLine?: number; anchor: string};

export type PhantomNotes = {
	/** The text a chat shows for a part of a file, with its notes in it; undefined when there is nothing to add. */
	view(file: string, content: string, startLine: number): Promise<string | undefined>;
	/** Takes the phantom comments out of a text about to be written; the file stays as it is. */
	take(file: string, text: string): Promise<Split>;
	/** Saves the notes of a write, after it. */
	place(file: string, written: Written): Promise<Saved[]>;
	add(file: string, line: number, text: string, by?: string): Promise<Saved>;
	edit(id: string, text: string): Promise<NoteInfo>;
	remove(id: string): Promise<NoteInfo>;
	list(project?: string): Promise<NoteInfo[]>;
	placeOf(file: string): Promise<Place | undefined>;
};

async function readLines(file: string): Promise<string[] | undefined> {
	// quiet: a file that is gone or cannot be read keeps its notes as they are
	const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => undefined);
	if (!handle) return undefined;
	try {
		const st = await handle.stat();
		if (!st.isFile() || st.size > FILE_MAX) return undefined;
		const text = await handle.readFile('utf8');
		return text.includes('\0') ? undefined : toLines(text);
	} finally {
		await handle.close();
	}
}

const exists = (p: string): Promise<boolean> => reach(p).then(() => true, () => false);
const indentOf = (line: string): string => /^\s*/.exec(line)?.[0] ?? '';

const infoOf = (project: string, rec: FileRecord, n: Note): NoteInfo => {
	const line = [...rec.versions].reverse().map(v => v.at[n.id] ?? LOST).find(l => l !== LOST);
	return {project, paths: rec.paths, id: n.id, text: n.text, at: n.at, anchor: n.anchor.text, ...(n.by !== undefined && {by: n.by}), ...(line !== undefined && {lastLine: line + 1})};
};

/** The record of a file: by its path, or, for a file that took the place of one that is gone, by its lines. */
async function recordOf(notes: ProjectNotes, place: Place, lines: readonly string[]): Promise<{rec?: FileRecord; renamed: boolean}> {
	const own = notes.files.filter(f => f.paths.includes(place.rel));
	if (own.length > 0) return {rec: own.length === 1 ? own[0] : [...own].sort((a, b) => likeness(b, lines) - likeness(a, lines))[0], renamed: false};
	let best: FileRecord | undefined;
	let score = RENAME_MIN;
	for (const f of notes.files) {
		const like = likeness(f, lines);
		if (like < score) continue;
		if ((await Promise.all(f.paths.map(p => exists(path.join(place.root, p))))).some(Boolean)) continue;
		best = f;
		score = like;
	}
	return best ? {rec: best, renamed: true} : {renamed: false};
}

const lineOfOffset = (text: string, offset: number): number => {
	let n = 0;
	for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) n++;
	return n;
};

const offsetOfLine = (text: string, line: number): number => {
	let at = 0;
	for (let n = 0; n < line; n++) {
		at = text.indexOf('\n', at) + 1;
		if (at === 0) return -1;
	}
	return at;
};

// Where the written text starts in the file as it is now.
function startOf(file: string, w: Written): number | undefined {
	if (w.old === undefined) return 0;
	const text = w.text.replace(/\r\n/g, '\n');
	const old = w.old.replace(/\r\n/g, '\n');
	if (w.at !== undefined && w.at >= 1) {
		const from = offsetOfLine(file, w.at - 1);
		const hit = from < 0 ? -1 : file.indexOf(text, from);
		if (hit >= 0 && lineOfOffset(file, hit) === w.at - 1) return w.at - 1;
	}
	const from = w.original === undefined || old === '' ? -1 : w.original.replace(/\r\n/g, '\n').indexOf(old);
	if (from >= 0 && file.startsWith(text, from)) return lineOfOffset(file, from);
	const at = text === '' ? -1 : file.indexOf(text);
	return at < 0 ? undefined : lineOfOffset(file, at);
}

export function createNotes(deps: NotesDeps): PhantomNotes {
	const store: Store = createStore(deps.dataDir);
	const log = deps.log ?? noopLog;
	const now = deps.now ?? (() => new Date());

	const locate = async (file: string): Promise<Place | undefined> => (isProse(file) ? undefined : placeOf(file, await deps.access()));

	const setLine = (rec: FileRecord, version: Version, note: Note, lines: readonly string[], wanted: number): number => {
		let line = Math.max(0, wanted);
		while (line < lines.length && (lines[line] as string).trim() === '') line++;
		delete note.below;
		if (line >= lines.length) {
			line = Math.min(wanted, lines.length) - 1;
			while (line > 0 && (lines[line] as string).trim() === '') line--;
			line = Math.max(0, line);
			note.below = true;
		}
		note.anchor = anchorOf(lines, line);
		// Its place in the other versions was that of the old line.
		for (const v of rec.versions) if (v !== version) delete v.at[note.id];
		version.at[note.id] = line;
		return line;
	};

	const put = async (place: Place, lines: string[], items: ReadonlyArray<{id?: string; text?: string; line: number}>, by?: string): Promise<Saved[]> =>
		store.change(place.project, async (notes, newId) => {
			let {rec, renamed} = await recordOf(notes, place, lines);
			if (!rec) notes.files.push((rec = {paths: [place.rel], notes: [], versions: []}));
			else if (renamed) rec.paths.push(place.rel);
			const {version} = resolve(rec, lines);
			const out: Saved[] = [];
			for (const item of items) {
				let note = item.id === undefined ? undefined : rec.notes.find(n => n.id === item.id);
				if (!note) {
					// An id of another file, or one made up: the text is a new note here.
					if (item.text === undefined || item.text === '') continue;
					note = {id: newId(), text: item.text, at: now().toISOString(), anchor: {text: '', before: [], after: []}, ...(by !== undefined && {by})};
					rec.notes.push(note);
				} else if (item.text !== undefined && item.text !== '' && item.text !== note.text) {
					note.text = item.text;
					note.at = now().toISOString();
				}
				out.push({id: note.id, line: setLine(rec, version, note, lines, item.line) + 1});
			}
			log.info('phantom notes saved', {count: out.length});
			return {save: true, result: out};
		});

	const find = async <T>(id: string, fn: (project: string, notes: ProjectNotes, rec: FileRecord, note: Note) => {save: boolean; result: T}): Promise<T> => {
		for (const project of await store.projects()) {
			if (!(await store.read(project)).files.some(f => f.notes.some(n => n.id === id))) continue;
			return store.change(project, async notes => {
				const rec = notes.files.find(f => f.notes.some(n => n.id === id));
				const note = rec?.notes.find(n => n.id === id);
				if (!rec || !note) throw new Error(`No phantom note ${id}`);
				return fn(project, notes, rec, note);
			});
		}
		throw new Error(`No phantom note ${id}`);
	};

	return {
		placeOf: locate,
		view: async (file, content, startLine) => {
			const place = await locate(file);
			if (!place) return undefined;
			const before = await store.read(place.project);
			if (before.files.length === 0) return undefined;
			const lines = await readLines(place.file);
			if (!lines) return undefined;
			const seen = await recordOf(before, place, lines);
			if (!seen.rec) return undefined;
			let rec = seen.rec;
			let {version, changed} = resolve(rec, lines);
			if (seen.renamed || changed) {
				// Worked out again under the lock: another chat may have written meanwhile. A failed save costs only the shortcut.
				try {
					await store.change(place.project, async notes => {
						const fresh = await recordOf(notes, place, lines);
						if (!fresh.rec) return {save: false, result: undefined};
						if (fresh.renamed) fresh.rec.paths.push(place.rel);
						rec = fresh.rec;
						({version} = resolve(rec, lines));
						return {save: true, result: undefined};
					});
				} catch (err) {
					log.warn('phantom notes not updated', {err});
				}
			}
			const rows = content.split('\n');
			const above = new Map<number, string[]>();
			const below = new Map<number, string[]>();
			const lost: string[] = [];
			for (const note of rec.notes) {
				const line = version.at[note.id] ?? LOST;
				if (line === LOST) {
					lost.push(note.id);
					continue;
				}
				const i = line - (startLine - 1);
				// The part shown may be cut or older than the file: a note goes only over the line it stands on.
				if (i < 0 || i >= rows.length || (rows[i] as string).trim() !== (lines[line] as string).trim()) continue;
				const text = row(place.rel, indentOf(lines[line] as string), {id: note.id, text: note.text, line: line + 1, changed: (lines[line] as string).trim() !== note.anchor.text});
				const side = note.below ? below : above;
				side.set(i, [...(side.get(i) ?? []), text]);
			}
			const head: string[] = [];
			if (startLine === 1 && lost.length > 0) {
				const others = await Promise.all(rec.paths.filter(p => p !== place.rel).map(p => exists(path.join(place.root, p))));
				// A new file under a name the noted file once had: its notes are at home elsewhere.
				if (!others.some(Boolean)) {
					const ids = lost.slice(0, LOST_SHOWN).join(', ') + (lost.length > LOST_SHOWN ? ', …' : '');
					head.push(bare(place.rel, '', `${lost.length === 1 ? '1 note lost its place' : `${lost.length} notes lost their place`} in this file: ${ids} (phantom show <id>)`));
				}
			}
			if (above.size === 0 && below.size === 0 && head.length === 0) return undefined;
			// A bare CR breaks the row and is not counted as a line, so every line keeps the number it has on disk.
			let out = '';
			rows.forEach((text, i) => {
				const over = [...(i === 0 ? head : []), ...(above.get(i) ?? [])];
				if (i === 0) out += over.map(r => `${r}\r`).join('');
				else out += over.map(r => `\r${r}`).join('') + '\n';
				out += text + (below.get(i) ?? []).map(r => `\r${r}`).join('');
			});
			return out;
		},
		take: async (file, text) => {
			if (!text.includes(MARK)) return {text, taken: []};
			const place = await locate(file);
			if (!place) return {text, taken: []};
			const lines = (await readLines(place.file)) ?? [];
			return split(text, new Set(lines.filter(l => l.includes(MARK))));
		},
		place: async (file, written) => {
			if (written.taken.length === 0) return [];
			const place = await locate(file);
			const lines = place && (await readLines(place.file));
			if (!place || !lines) throw new Error('The phantom notes could not be saved: the file cannot be read');
			const start = startOf(lines.join('\n'), written);
			if (start === undefined) throw new Error('The phantom notes could not be saved: the edited lines were not found in the file');
			return put(place, lines, written.taken.map(t => ({...t, line: start + t.line})), written.by);
		},
		add: async (file, line, raw, by) => {
			const text = cleanText(raw);
			if (text === '') throw new Error('The note is empty');
			if (isProse(file)) throw new Error('Text documents have no phantom comments');
			const place = await locate(file);
			if (!place) throw new Error('Phantom comments belong to the files of a project in the workplace');
			const lines = await readLines(place.file);
			if (!lines) throw new Error(`Cannot read ${place.rel}`);
			if (!Number.isInteger(line) || line < 1 || line > lines.length) throw new Error(`${place.rel} has lines 1 to ${lines.length}`);
			return (await put(place, lines, [{text, line: line - 1}], by))[0] as Saved;
		},
		edit: (id, raw) =>
			find(id, (project, _notes, rec, note) => {
				const text = cleanText(raw);
				if (text === '') throw new Error('The note is empty');
				note.text = text;
				note.at = now().toISOString();
				return {save: true, result: infoOf(project, rec, note)};
			}),
		remove: id =>
			find(id, (project, _notes, rec, note) => {
				const info = infoOf(project, rec, note);
				rec.notes = rec.notes.filter(n => n !== note);
				for (const v of rec.versions) delete v.at[id];
				return {save: true, result: info};
			}),
		list: async project => {
			const names = project === undefined ? await store.projects() : [project];
			const out: NoteInfo[] = [];
			for (const p of names) for (const rec of (await store.read(p)).files) for (const n of rec.notes) out.push(infoOf(p, rec, n));
			return out;
		},
	};
}
