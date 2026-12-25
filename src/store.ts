import {randomBytes} from 'node:crypto';
import {mkdir, open, readdir, readFile, rename, stat, unlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {FileRecord} from './anchor.js';
import {isProjectName} from './deps/project.js';

export const STORE_VERSION = 1;
const NOTES_DIR = 'notes';
const COUNTER = 'counter.json';
const LOCK = 'lock';
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;

export type ProjectNotes = {v: number; files: FileRecord[]};

export type Store = {
	projects(): Promise<string[]>;
	read(project: string): Promise<ProjectNotes>;
	/** Changes a project's notes; nothing is written when `fn` returns false. */
	change<T>(project: string, fn: (notes: ProjectNotes, newId: () => string) => Promise<{save: boolean; result: T}>): Promise<T>;
};

const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseNotes(text: string): ProjectNotes {
	const raw = JSON.parse(text) as unknown;
	const ok =
		isRecord(raw) &&
		raw.v === STORE_VERSION &&
		Array.isArray(raw.files) &&
		raw.files.every(f => isRecord(f) && Array.isArray(f.paths) && Array.isArray(f.notes) && Array.isArray(f.versions));
	if (!ok) throw new Error('not a notes file of this version');
	return raw as ProjectNotes;
}

async function writeWhole(file: string, text: string): Promise<void> {
	const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
	try {
		await writeFile(tmp, text, {mode: 0o600, flag: 'wx'});
		await rename(tmp, file);
	} catch (err) {
		await unlink(tmp).catch(() => undefined);
		throw err;
	}
}

// Every chat of every window writes here, some from processes of their own.
async function withLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
	const file = path.join(dir, LOCK);
	await mkdir(dir, {recursive: true, mode: 0o700});
	const until = Date.now() + LOCK_WAIT_MS;
	for (;;) {
		try {
			await (await open(file, 'wx', 0o600)).close();
			break;
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
			const age = await stat(file).then(s => Date.now() - s.mtimeMs, () => 0);
			if (age > LOCK_STALE_MS) {
				await unlink(file).catch(() => undefined);
				continue;
			}
			if (Date.now() > until) throw new Error('The phantom notes are busy; try again');
			await new Promise(r => setTimeout(r, 10 + Math.random() * 20));
		}
	}
	try {
		return await fn();
	} finally {
		await unlink(file).catch(() => undefined);
	}
}

export function createStore(dataDir: string): Store {
	const dir = path.join(dataDir, NOTES_DIR);
	const fileOf = (project: string): string => {
		if (!isProjectName(project)) throw new Error('Invalid project name');
		return path.join(dir, `${project}.json`);
	};
	const read = async (project: string): Promise<ProjectNotes> => {
		const file = fileOf(project);
		let text: string;
		try {
			text = await readFile(file, 'utf8');
		} catch (err) {
			if (isMissing(err)) return {v: STORE_VERSION, files: []};
			throw err;
		}
		try {
			return parseNotes(text);
		} catch {
			// Never treated as empty: the next save would drop every note.
			throw new Error(`The phantom notes of ${project} cannot be read: ${file}`);
		}
	};
	return {
		projects: async () => {
			const names = await readdir(dir).catch(err => {
				if (isMissing(err)) return [] as string[];
				throw err;
			});
			return names.filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).filter(isProjectName).sort();
		},
		read,
		change: (project, fn) =>
			withLock(dataDir, async () => {
				const notes = await read(project);
				const counter = path.join(dataDir, COUNTER);
				let next: number | undefined;
				const last = await readFile(counter, 'utf8').then(
					t => {
						const n = (JSON.parse(t) as {next?: unknown}).next;
						if (!Number.isSafeInteger(n) || (n as number) < 1) throw new Error(`The counter of phantom notes cannot be read: ${counter}`);
						return n as number;
					},
					err => {
						if (isMissing(err)) return 1;
						throw err;
					},
				);
				const {save, result} = await fn(notes, () => {
					next ??= last;
					return `k${next++}`;
				});
				if (next !== undefined) await writeWhole(counter, `${JSON.stringify({next})}\n`);
				if (save) {
					notes.files = notes.files.filter(f => f.notes.length > 0);
					await mkdir(dir, {recursive: true, mode: 0o700});
					await writeWhole(fileOf(project), `${JSON.stringify(notes)}\n`);
				}
				return result;
			}),
	};
}
