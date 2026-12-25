import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MARK, row, SHOWN_MAX, split} from '../src/marker.js';

const M = MARK;

test('a row of its own is taken out and names the line under it', () => {
	const r = split(`a();\n\t// ${M} lock first\n\tb();\n`);
	assert.equal(r.text, 'a();\n\tb();\n');
	assert.deepEqual(r.taken, [{text: 'lock first', line: 1}]);
});

test('every comment sign, and rows wrapped over several lines as one note', () => {
	for (const sign of ['//', '#', '--', ';', '%', '///']) assert.deepEqual(split(`${sign} ${M} x\ncode`), {text: 'code', taken: [{text: 'x', line: 0}]});
	for (const [open, close] of [['/*', '*/'], ['<!--', '-->'], ['{/*', '*/}']]) assert.deepEqual(split(`${open} ${M} x ${close}\ncode`), {text: 'code', taken: [{text: 'x', line: 0}]});
	assert.deepEqual(split(`# ${M} one\n# ${M} two\ncode`).taken, [{text: 'one two', line: 0}]);
	assert.deepEqual(split(`/* ${M} one\n   two */\ncode`), {text: 'code', taken: [{text: 'one two', line: 0}]});
});

test('a block that does not close, or has code behind it, is refused whole', () => {
	for (const t of [`/* ${M} x\ncode`, `/* ${M} x */ code();`]) {
		const r = split(t);
		assert.ok(r.problem);
		assert.equal(r.text, t);
		assert.deepEqual(r.taken, []);
	}
});

test('a note behind code stands over that line', () => {
	assert.deepEqual(split(`a();\nb(); // ${M} why`), {text: 'a();\nb();', taken: [{text: 'why', line: 1}]});
});

test('the mark in a string, and lines the file has already, stay', () => {
	for (const t of [`const m = '${M}';`, `log("a // ${M} b");`, `x = "// ${M}"`]) assert.deepEqual(split(t), {text: t, taken: []});
	const own = `// ${M} in the file`;
	assert.deepEqual(split(`${own}\n// ${M} new\ncode`, new Set([own])), {text: `${own}\ncode`, taken: [{text: 'new', line: 1}]});
});

test('a shown row comes back as the note it is; a cut one keeps the saved text', () => {
	const shown = row('a.ts', '\t', {id: 'k3', text: 'short', line: 43, changed: true});
	assert.equal(shown, `\t// ${M} k3 (line 43, code changed since): short`);
	assert.deepEqual(split(`${shown}\ncode`).taken, [{id: 'k3', text: 'short', line: 0}]);
	for (const form of ['k3', 'k3 (line 43)', 'k3 (code changed since)']) assert.deepEqual(split(`// ${M} ${form}: short\ncode`).taken, [{id: 'k3', text: 'short', line: 0}]);
	const cut = row('a.css', '', {id: 'k4', text: 'x'.repeat(SHOWN_MAX + 1), line: 2, changed: false});
	assert.deepEqual(split(`${cut}\ncode`).taken, [{id: 'k4', line: 0}]);
	assert.deepEqual(split(`a\r${shown}\nb`), {text: 'a\nb', taken: [{id: 'k3', text: 'short', line: 1}]});
});

test('CRLF text keeps its line ends', () => {
	assert.deepEqual(split(`a\r\n// ${M} x\r\nb\r\n`), {text: 'a\r\nb\r\n', taken: [{text: 'x', line: 1}]});
});

test('a note cannot break out of its row', () => {
	assert.equal(split(`// ${M} a\u0007b\u2028c\ncode`).taken[0]?.text, 'a b c');
});
