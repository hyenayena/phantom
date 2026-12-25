import assert from 'node:assert/strict';
import {readdir, readFile, rename, rm, stat, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {MARK} from '../src/marker.js';
import {world, type World} from './helpers.js';

const M = MARK;
const CODE = 'function f() {\n\tawait lock();\n\treturn load();\n}\n';
const A = 'workplace/web/src/a.ts';

// What a provider does for a Write or an Edit: take, write, place.
async function save(w: World, file: string, text: string, old?: string) {
	const original = old === undefined ? undefined : await readFile(file, 'utf8');
	const r = await w.notes.take(file, text);
	assert.equal(r.problem, undefined);
	await writeFile(file, original === undefined ? r.text : original.replace(old as string, () => r.text));
	return w.notes.place(file, {text: r.text, taken: r.taken, ...(old !== undefined && {old, original: original as string}), by: 'claude'});
}
const view = async (w: World, file: string) => w.notes.view(file, await readFile(file, 'utf8'), 1);

test('a note written with a file is not on disk and is shown on its own row, with no line counted', async () => {
	const w = await world();
	const file = await w.write(A, '');
	const saved = await save(w, file, CODE.replace('\tawait', `\t// ${M} two chats\n\tawait`));
	assert.deepEqual(saved, [{id: 'k1', line: 2}]);
	assert.equal(await readFile(file, 'utf8'), CODE);
	const shown = await view(w, file);
	assert.equal(shown, `function f() {\r\t// ${M} k1 (line 2): two chats\n\tawait lock();\n\treturn load();\n}\n`);
	assert.equal(shown?.split('\n').length, CODE.split('\n').length);
});

test('a line said by the provider decides between equal texts, and a wrong one does not', async () => {
	const w = await world();
	const file = await w.write(A, 'x();\ny();\nx();\nz();\n');
	const taken = [{text: 'the second', line: 0}];
	assert.deepEqual(await w.notes.place(file, {text: 'x();', old: 'w();', taken, at: 3}), [{id: 'k1', line: 3}]);
	assert.deepEqual(await w.notes.place(file, {text: 'z();', old: 'w();', taken, at: 2}), [{id: 'k2', line: 4}]);
	assert.deepEqual(await w.notes.place(file, {text: 'z();', old: 'w();', taken, at: 40}), [{id: 'k3', line: 4}]);
});

test('an edit places its notes, also behind its last line and in a repeated text', async () => {
	const w = await world();
	const file = await w.write(A, `x();\ny();\n${CODE}x();\nz();\n`);
	assert.deepEqual(await save(w, file, `x();\n// ${M} about z`, 'x();\nz();'.slice(0, 4)), [{id: 'k1', line: 2}]);
	assert.deepEqual(await save(w, file, `\t// ${M} result\n\treturn cached();`, '\treturn load();'), [{id: 'k2', line: 5}]);
	assert.match((await view(w, file)) ?? '', new RegExp(`lock\\(\\);\\r\\t// ${M} k2 \\(line 5\\): result\\n\\treturn cached`, 'u'));
});

test('a part of a file shows only its own notes, on the right lines', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	await w.notes.add(file, 2, 'lock');
	await w.notes.add(file, 3, 'load');
	assert.equal(await w.notes.view(file, '\treturn load();\n}', 3), `\t// ${M} k2 (line 3): load\r\treturn load();\n}`);
	assert.equal(await w.notes.view(file, '}', 4), undefined);
	assert.equal(await w.notes.view(file, 'not the line of the file', 2), undefined);
});

test('a note at the end of a file stands under the last line', async () => {
	const w = await world();
	const file = await w.write(A, '');
	await save(w, file, `a();\n// ${M} more to come\n`);
	assert.equal(await view(w, file), `a();\r// ${M} k1 (line 1): more to come\n`);
});

test('changes from outside: the line moves, changes, goes and comes back', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	await w.notes.add(file, 2, 'why');
	await writeFile(file, `// top\n${CODE}`);
	assert.match((await view(w, file)) ?? '', /k1 \(line \d+\): why\n\tawait lock/);
	await writeFile(file, CODE.replace('lock()', 'lock(key)'));
	assert.match((await view(w, file)) ?? '', /k1 \(line \d+, code changed since\): why\n\tawait lock\(key\)/);
	await writeFile(file, CODE.replace('\tawait lock();\n', ''));
	assert.equal((await view(w, file))?.split('\r')[0], `// ${M} 1 note lost their place in this file: k1 (phantom show <id>)`.replace('their', 'its'));
	await writeFile(file, CODE);
	assert.match((await w.again().view(file, CODE, 1)) ?? '', /k1 \(line \d+\): why\n\tawait lock/);
});

test('a note left out of a rewrite stays; one written back with its id moves and changes', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	await w.notes.add(file, 2, 'why');
	assert.deepEqual(await save(w, file, `${CODE}more();\n`), []);
	assert.match((await view(w, file)) ?? '', /k1 \(line \d+\): why\n\tawait/);
	assert.deepEqual(await save(w, file, CODE.replace('\treturn', `\t// ${M} k1: new\n\treturn`)), [{id: 'k1', line: 3}]);
	assert.match((await view(w, file)) ?? '', /k1 \(line \d+\): new\n\treturn/);
	assert.equal((await w.notes.list()).length, 1);
});

test('a renamed file keeps its notes; a copy and a new file under the old name get none', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	await w.notes.add(file, 2, 'why');
	const copy = await w.write('workplace/web/src/copy.ts', CODE);
	assert.equal(await view(w, copy), undefined);
	const moved = path.join(path.dirname(file), 'b.ts');
	await rm(copy);
	await rename(file, moved);
	assert.match((await view(w, moved)) ?? '', /k1 \(line \d+\): why/);
	await writeFile(file, 'other();\nthings();\n');
	assert.equal(await view(w, file), undefined);
});

test('worktrees and stages share the notes of the project; other places have none', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	await w.notes.add(file, 2, 'why');
	for (const p of ['workplace/web/.yena-worktrees/fix/src/a.ts', 'stage/web-stage-1/src/a.ts']) assert.match((await view(w, await w.write(p, CODE))) ?? '', /k1 \(line \d+\): why/);
	for (const p of ['elsewhere/a.ts', 'workplace/loose.ts']) {
		const other = await w.write(p, CODE);
		assert.equal(await view(w, other), undefined);
		await assert.rejects(w.notes.add(other, 1, 'x'), /project/);
	}
	const link = path.join(w.workplace, 'web', 'out.ts');
	await symlink(await w.write('elsewhere/b.ts', CODE), link);
	assert.equal(await w.notes.placeOf(link), undefined);
});

test('documents keep the mark: it may be an example', async () => {
	const w = await world();
	const file = await w.write('workplace/web/README.md', '');
	const text = `// ${M} k3: an example\n`;
	assert.deepEqual(await w.notes.take(file, text), {text, taken: []});
	await assert.rejects(w.notes.add(file, 1, 'x'), /documents/);
});

test('notes of many chats at once are all kept, with ids of their own', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	const saved = await Promise.all(Array.from({length: 20}, (_, i) => w.again().add(file, 1 + (i % 4), `n${i}`)));
	assert.equal(new Set(saved.map(s => s.id)).size, 20);
	assert.equal((await w.notes.list('web')).length, 20);
});

test('the store is private, holds no text of the file but the noted line, and a broken one is not overwritten', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	await w.notes.add(file, 2, 'why');
	const store = path.join(w.data, 'notes', 'web.json');
	const text = await readFile(store, 'utf8');
	assert.ok(text.includes('await lock();') && !text.includes('load()'));
	assert.equal((await stat(store)).mode & 0o777, 0o600);
	assert.deepEqual((await readdir(w.data)).sort(), ['counter.json', 'notes']);
	await writeFile(store, '{broken');
	await assert.rejects(w.notes.add(file, 2, 'x'), /cannot be read/);
	assert.equal(await readFile(store, 'utf8'), '{broken');
});

test('edit and remove', async () => {
	const w = await world();
	const file = await w.write(A, CODE);
	await w.notes.add(file, 2, 'why');
	assert.equal((await w.notes.edit('k1', 'better')).text, 'better');
	assert.match((await view(w, file)) ?? '', /k1 \(line \d+\): better/);
	await w.notes.remove('k1');
	assert.equal(await view(w, file), undefined);
	await assert.rejects(w.notes.remove('k1'), /No phantom note k1/);
	assert.equal((await w.notes.add(file, 2, 'again')).id, 'k2');
});
