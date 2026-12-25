import path from 'node:path';
import type {Logger} from '../../../src/api.js';
import {accessReader} from './deps/project.js';
import {MARK} from './marker.js';
import {createNotes, type PhantomNotes} from './notes.js';

// The public entry: a chat provider shows the notes in what its model reads and takes them out of what it writes.

export type {NoteInfo, PhantomNotes, Saved, Written} from './notes.js';
export type {Split, Taken} from './marker.js';
export {MARK};

export const phantomDataDirFor = (moduleDataDir: string): string => path.join(path.dirname(moduleDataDir), 'phantom');

export function phantomNotes(moduleDataDir: string, log?: Logger): PhantomNotes {
	const access = accessReader(moduleDataDir);
	return createNotes({dataDir: phantomDataDirFor(moduleDataDir), access: () => access.read(), ...(log && {log})});
}

/** The names a provider's model knows its file tools by. */
export type ToolNames = {edit: string; write: string; shell: string; search: string};

/** What a model is told about phantom comments. */
export const phantomHint = (t: ToolNames): string =>
	[
		`Phantom comments are your own notes on lines of project code. They are shown when you read a file, on a row of their own over the line they are about ("// ${MARK} k3 (line 42): text", where 42 is the line it is about; the row has no number of its own), and they are never in the file: ${t.shell}, ${t.search}, git and people do not see them.`,
		`To leave one, write a row "// ${MARK} text" (with the comment sign of the language) over the line in an ${t.edit} or ${t.write}: it is saved and taken out before the file is written. Never write one with ${t.shell}: that puts it on disk.`,
		'Put there what only you need later: why this way, what was tried, what depends on it. An ordinary comment stays for what a person reading the code needs (a public API, a safety reason, a linter directive).',
		'Leave phantom rows out of old_string: they are not in the file, so the edit would not match.',
		'Notes stay when you leave them out of an edit; the console lines "phantom list", "phantom show <id>", "phantom edit <id> <text>" and "phantom rm <id>" manage them. Remove a note that is no longer true.',
	].join(' ');

export const PHANTOM_HINT = phantomHint({edit: 'Edit', write: 'Write', shell: 'Bash', search: 'Grep'});
