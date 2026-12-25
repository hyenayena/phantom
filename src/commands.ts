import path from 'node:path';
import type {Command, CommandContext, StyledBlock, Subcommand} from '../../../src/api.js';
import {commandError, line, printStyled, sanitizeText, span} from './deps/core.js';
import {isProjectName, type ProjectAccess} from './deps/project.js';
import type {NoteInfo, PhantomNotes} from './notes.js';

export type PhantomDeps = {
	notes: PhantomNotes;
	access: () => Promise<ProjectAccess | undefined>;
	/** The paths an assistant may not read, as the rules module says. */
	denied: () => Promise<string[]>;
};

const USAGE = 'phantom <subcommand>';
const SHORT = 200;
const ID = {name: 'id', description: 'The note, as phantom list shows it (k3)'};
const TEXT = {name: 'text', description: 'The note', repeatable: true};

const subcommands: Subcommand[] = [
	{
		name: 'list',
		aliases: ['ls'],
		usage: 'phantom list [<project> | <file>]',
		description: 'List the notes of every project, of one, or of a file or folder',
		args: [{name: 'where', description: 'A project, <project>/<path>, or an absolute path', optional: true}],
		agent: 'safe',
	},
	{name: 'show', usage: 'phantom show <id>…', description: 'Show notes in full, with the line they were written for', args: [{...ID, repeatable: true}], agent: 'safe'},
	{
		name: 'add',
		usage: 'phantom add <file>:<line> <text>',
		description: 'Leave a note over a line; the file is not changed',
		args: [{name: 'file:line', description: '<project>/<path> or an absolute path, and the line number'}, TEXT],
		agent: 'safe',
	},
	{name: 'edit', usage: 'phantom edit <id> <text>', description: "Replace a note's text", args: [ID, TEXT], agent: 'safe'},
	{name: 'rm', aliases: ['remove'], usage: 'phantom rm <id>…', description: 'Delete notes', args: [{...ID, repeatable: true}], agent: 'confirm'},
];

const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

export function createPhantomCommand(deps: PhantomDeps): Command {
	const {notes} = deps;

	const absolute = async (name: string): Promise<string> => {
		if (path.isAbsolute(name)) return path.normalize(name);
		const workplace = (await deps.access())?.roots[0];
		if (workplace === undefined) throw commandError('failed', 'The project module says nothing about the workplace');
		const file = path.join(workplace, name);
		if (!inside(file, workplace)) throw commandError('invalid', 'The path leaves the workplace');
		return file;
	};

	// An assistant sees no note of a file it may not read, and writes notes only where it may write.
	const readable = async (ctx: CommandContext): Promise<(n: NoteInfo) => boolean> => {
		if (ctx.caller === undefined) return () => true;
		const [denied, access] = await Promise.all([deps.denied(), deps.access()]);
		const workplace = access?.roots[0];
		if (workplace === undefined) return () => false;
		return n => !n.paths.some(p => denied.some(d => inside(path.join(workplace, n.project, p), d)));
	};
	const checkWritable = async (ctx: CommandContext, file: string, project: string): Promise<void> => {
		if (ctx.caller === undefined) return;
		if ((await deps.denied()).some(d => inside(file, d))) throw commandError('invalid', 'The rules close that file');
		if (!((await deps.access())?.writable ?? []).some(w => inside(file, w))) throw commandError('not-isolated', `${project} is read-only; run "project isolate ${project}" first`);
	};
	const byId = async (ctx: CommandContext, id: string): Promise<NoteInfo> => {
		const see = await readable(ctx);
		const n = (await notes.list()).find(x => x.id === id);
		if (!n || !see(n)) throw commandError('not-found', `No phantom note ${sanitizeText(id, 20)}. Run "phantom list"`);
		return n;
	};
	const mayChange = async (ctx: CommandContext, id: string): Promise<void> => {
		const n = await byId(ctx, id);
		if (ctx.caller === undefined) return;
		await checkWritable(ctx, await absolute(path.join(n.project, n.paths.at(-1) as string)), n.project);
	};

	const where = (n: NoteInfo): string => `${n.project}/${n.paths.at(-1) ?? ''}${n.lastLine === undefined ? '' : `:${n.lastLine}`}`;

	const list = async (ctx: CommandContext, arg: string | undefined): Promise<StyledBlock[]> => {
		const see = await readable(ctx);
		let project: string | undefined;
		let under: string | undefined;
		if (arg !== undefined && isProjectName(arg)) project = arg;
		else if (arg !== undefined) {
			const place = await notes.placeOf(await absolute(arg));
			if (!place) throw commandError('not-found', `${sanitizeText(arg, 200)} is not in a project of the workplace`);
			({project, rel: under} = place);
		}
		const found = (await notes.list(project)).filter(n => see(n) && (under === undefined || n.paths.some(p => inside(p, under as string))));
		if (found.length === 0) return [line('No phantom notes')];
		found.sort((a, b) => a.project.localeCompare(b.project) || (a.paths.at(-1) ?? '').localeCompare(b.paths.at(-1) ?? '') || (a.lastLine ?? 0) - (b.lastLine ?? 0));
		return found.map(n => line(span(n.id, {bold: true}), '  ', span(sanitizeText(where(n), 300), {tone: 'accent'}), '  ', sanitizeText(n.text, SHORT)));
	};

	const show = (n: NoteInfo): StyledBlock[] => [
		line(span(n.id, {bold: true}), '  ', span(sanitizeText(where(n), 300), {tone: 'accent'})),
		line(sanitizeText(n.text, 4000)),
		line(span(`${n.at.slice(0, 10)}${n.by === undefined ? '' : `, ${sanitizeText(n.by, 40)}`}, written for: ${sanitizeText(n.anchor, 200)}`, {tone: 'muted'})),
	];

	return {
		name: 'phantom',
		description: "Phantom comments: the assistant's notes on code, kept outside the files",
		usage: USAGE,
		args: [{name: 'subcommand', description: 'What to do; see the subcommands'}],
		agent: 'confirm',
		subcommands,
		async run(args, ctx) {
			const [sub, ...rest] = args;
			const failed = async <T>(p: Promise<T>): Promise<T> => p.catch(err => {
				throw commandError('failed', err instanceof Error ? err.message : String(err));
			});
			switch (sub) {
				case undefined:
				case 'help':
					return ctx.showHelp ? ctx.showHelp() : ctx.print(USAGE);
				case 'list':
				case 'ls':
					if (rest.length > 1) throw commandError('usage', 'Usage: phantom list [<project> | <file>]');
					return printStyled(ctx, await list(ctx, rest[0]));
				case 'show': {
					if (rest.length === 0) throw commandError('usage', 'Usage: phantom show <id>…');
					const blocks: StyledBlock[] = [];
					for (const id of rest) blocks.push(...show(await byId(ctx, id)));
					return printStyled(ctx, blocks);
				}
				case 'add': {
					const m = /^(.+):([1-9][0-9]{0,8})$/.exec(rest[0] ?? '');
					if (!m || rest.length < 2) throw commandError('usage', 'Usage: phantom add <file>:<line> <text>');
					const file = await absolute(m[1] as string);
					const place = await notes.placeOf(file);
					if (place) await checkWritable(ctx, place.file, place.project);
					const saved = await failed(notes.add(file, Number(m[2]), rest.slice(1).join(' '), ctx.caller));
					return ctx.print(`Saved ${saved.id} over line ${saved.line}`);
				}
				case 'edit': {
					if (rest.length < 2) throw commandError('usage', 'Usage: phantom edit <id> <text>');
					await mayChange(ctx, rest[0] as string);
					const n = await failed(notes.edit(rest[0] as string, rest.slice(1).join(' ')));
					return ctx.print(`Changed ${n.id}`);
				}
				case 'rm':
				case 'remove': {
					if (rest.length === 0) throw commandError('usage', 'Usage: phantom rm <id>…');
					const ids = [...new Set(rest)];
					for (const id of ids) await mayChange(ctx, id);
					for (const id of ids) await failed(notes.remove(id));
					return ctx.print(`Deleted ${ids.join(', ')}`);
				}
				default:
					throw commandError('usage', `Unknown subcommand: ${sanitizeText(sub, 64)}. Usage: phantom list | show | add | edit | rm`);
			}
		},
	};
}
