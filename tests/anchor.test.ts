import assert from 'node:assert/strict';
import {test} from 'node:test';
import {anchorOf, type FileRecord, LOST, resolve, VERSIONS_MAX} from '../src/anchor.js';
import {hashLines, matchLines} from '../src/lines.js';

const BASE = ['import a;', '', 'function f() {', '\tawait lock();', '\tconst t = load();', '\treturn t;', '}', '', 'function g() {', '\treturn 1;', '}'];

const noted = (line: number, lines = BASE): FileRecord => {
	const rec: FileRecord = {paths: ['a.ts'], notes: [{id: 'k1', text: 'n', at: '', anchor: anchorOf(lines, line)}], versions: []};
	resolve(rec, lines).version.at['k1'] = line;
	return rec;
};
const at = (rec: FileRecord, lines: string[]): number => resolve(rec, lines).version.at['k1'] as number;

test('lines are matched across inserts, deletes and repeated lines', () => {
	const b = ['new', ...BASE.slice(0, 7), 'x', ...BASE.slice(7)];
	const map = matchLines(hashLines(BASE), hashLines(b));
	assert.deepEqual([...map], [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12]);
	assert.deepEqual([...matchLines(['a', 'a', 'b'], ['a', 'b'])], [0, -1, 1]);
	assert.deepEqual([...matchLines(['a'], [])], [-1]);
});

test('a note follows its line down, through indentation and a small rewording', () => {
	assert.equal(at(noted(3), ['x', 'y', ...BASE]), 5);
	assert.equal(at(noted(3), BASE.map(l => `\t${l}`)), 3);
	assert.equal(at(noted(3), BASE.map(l => l.replace('lock()', 'lock(key)'))), 3);
});

test('a deleted line loses its note, and it comes back with the line', () => {
	const rec = noted(3);
	const without = BASE.filter((_, i) => i !== 3);
	assert.equal(at(rec, without), LOST);
	assert.equal(at(rec, ['top', ...BASE]), 4);
	assert.equal(at(rec, without), LOST);
	assert.equal(at(rec, BASE), 3);
});

test('a line that says nothing is not found again among its likes', () => {
	const lines = ['a();', '}', 'b();', '}'];
	assert.equal(at(noted(1, lines), ['c();', '}', 'd();', '}', 'e();', '}']), LOST);
});

test('a moved function takes its note along', () => {
	const moved = [...BASE.slice(0, 2), ...BASE.slice(8), '', ...BASE.slice(2, 7)];
	assert.equal(moved[at(noted(3), moved)], '\tawait lock();');
});

test('the versions kept are bounded and the first is not forgotten while it is used', () => {
	const rec = noted(3);
	for (let i = 0; i < 40; i++) {
		assert.equal(at(rec, [`v${i}`, ...BASE]), 4);
		assert.equal(at(rec, BASE), 3);
	}
	assert.equal(rec.versions.length, VERSIONS_MAX);
});

test('a big rewritten file is matched quickly', () => {
	const a = Array.from({length: 20_000}, (_, i) => `line ${i % 7} ${i % 3 === 0 ? i : ''}`);
	const b = a.filter((_, i) => i % 11 !== 0);
	const start = performance.now();
	matchLines(hashLines(a), hashLines(b));
	assert.ok(performance.now() - start < 2000);
});
