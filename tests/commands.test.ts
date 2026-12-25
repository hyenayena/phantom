import assert from 'node:assert/strict';
import path from 'node:path';
import {test} from 'node:test';
import type {CommandContext} from '../../../src/api.js';
import {createPhantomCommand} from '../src/commands.js';
import {world, type World} from './helpers.js';

const CODE = 'one();\ntwo();\n';

const runner = (w: World, denied: string[] = []) => {
	const command = createPhantomCommand({notes: w.notes, access: async () => w.access, denied: async () => denied});
	return async (args: string[], caller?: string): Promise<string> => {
		const out: string[] = [];
		const ctx = {print: (t: string) => out.push(t), clear: () => {}, exit: () => {}, ...(caller !== undefined && {caller})} as CommandContext;
		await command.run(args, ctx);
		return out.join('\n');
	};
};

test('add, list, show, edit and rm', async () => {
	const w = await world();
	await w.write('workplace/web/a.ts', CODE);
	const run = runner(w);
	assert.match(await run(['list']), /No phantom notes/);
	assert.equal(await run(['add', 'web/a.ts:2', 'needs', 'one']), 'Saved k1 over line 2');
	for (const where of [[], ['web'], ['web/a.ts'], [path.join(w.workplace, 'web/a.ts')]]) assert.match(await run(['list', ...where]), /k1 {2}web\/a\.ts:2 {2}needs one/);
	assert.match(await run(['edit', 'k1', 'needs', 'two']), /Changed k1/);
	assert.match(await run(['show', 'k1']), /needs two[\s\S]*written for: two\(\);/);
	assert.match(await run(['rm', 'k1']), /Deleted k1/);
	await assert.rejects(run(['show', 'k1']), /No phantom note k1/);
});

test('bad input', async () => {
	const w = await world();
	await w.write('workplace/web/a.ts', CODE);
	const run = runner(w);
	for (const args of [['add', 'web/a.ts', 'x'], ['add', 'web/a.ts:1'], ['rm'], ['nope']]) await assert.rejects(run(args), /[Uu]sage/);
	await assert.rejects(run(['add', 'web/a.ts:9', 'x']), /lines 1 to 3/);
	await assert.rejects(run(['add', '../../x:1', 'x']), /leaves the workplace/);
});

test('an assistant sees and changes only what the rules and the isolation leave it', async () => {
	const w = await world();
	const secret = await w.write('workplace/web/secret/s.ts', CODE);
	await w.write('workplace/web/a.ts', CODE);
	await w.write('workplace/other/b.ts', CODE);
	const run = runner(w, [path.dirname(secret)]);
	await run(['add', 'web/secret/s.ts:1', 'hidden']);
	await run(['add', 'other/b.ts:1', 'elsewhere']);
	assert.match(await run(['list']), /hidden/);
	const seen = await run(['list'], 'claude');
	assert.ok(!seen.includes('hidden') && seen.includes('elsewhere'));
	await assert.rejects(run(['show', 'k1'], 'claude'), /No phantom note/);
	await assert.rejects(run(['rm', 'k1'], 'claude'), /No phantom note/);
	await assert.rejects(run(['edit', 'k2', 'x'], 'claude'), /project isolate other/);
	await assert.rejects(run(['add', 'other/b.ts:1', 'x'], 'claude'), /project isolate other/);
	await assert.rejects(run(['add', 'web/secret/s.ts:1', 'x'], 'claude'), /rules close/);
	assert.match(await run(['add', 'web/a.ts:1', 'x'], 'claude'), /Saved k3/);
});
