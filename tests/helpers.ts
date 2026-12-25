import {mkdir, mkdtemp, realpath, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {ProjectAccess} from '../src/deps/project.js';
import {createNotes, type PhantomNotes} from '../src/notes.js';

export type World = {dir: string; data: string; workplace: string; access: ProjectAccess; notes: PhantomNotes; again: () => PhantomNotes; write: (rel: string, text: string) => Promise<string>};

export async function world(): Promise<World> {
	const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'phantom-')));
	const workplace = path.join(dir, 'workplace');
	const stage = path.join(dir, 'stage');
	const data = path.join(dir, 'data', 'phantom');
	await mkdir(path.join(workplace, 'web'), {recursive: true});
	const access: ProjectAccess = {
		roots: [workplace, stage],
		docs: path.join(dir, 'docs'),
		managed: [],
		writable: [path.join(workplace, 'web')],
		stages: [{path: path.join(stage, 'web-stage-1'), project: 'web'}],
	};
	const again = (): PhantomNotes => createNotes({dataDir: data, access: async () => access});
	return {
		dir,
		data,
		workplace,
		access,
		again,
		notes: again(),
		write: async (rel, text) => {
			const file = path.join(dir, rel);
			await mkdir(path.dirname(file), {recursive: true});
			await writeFile(file, text);
			return file;
		},
	};
}
