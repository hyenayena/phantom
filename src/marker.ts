import path from 'node:path';

// How a phantom comment looks in the text the model reads and writes: the file's own comment sign, the mark, and
// for a saved note its id and line ("// <mark> k3 (line 42): the text"). The number is said in the row because the row
// itself has none and a model may take it for the end of the line before.

export const MARK = '\u{1F47B}';
export const TEXT_MAX = 2000;
export const SHOWN_MAX = 160;

const SLASH = ['//', ''] as const;
const HASH = ['#', ''] as const;
const DASH = ['--', ''] as const;
const SEMI = [';', ''] as const;
const PERCENT = ['%', ''] as const;
const BLOCK = ['/*', ' */'] as const;
const HTML = ['<!--', ' -->'] as const;

type Sign = readonly [string, string];

const SIGNS: ReadonlyArray<readonly [Sign, string]> = [
	[SLASH, 'ts tsx mts cts js jsx mjs cjs go rs c h cc cpp cxx hpp hh ino cs java kt kts swift scala dart php proto zig scss less groovy gradle sol v sv glsl wgsl frag vert m mm jsonc json5 json'],
	[HASH, 'py pyi rb sh bash zsh fish yaml yml toml pl pm r jl ex exs nix tf hcl mk cmake conf cfg properties graphql gql ps1 dockerfile makefile gemfile rakefile'],
	[DASH, 'sql lua hs elm ada vhd vhdl'],
	[SEMI, 'lisp cl clj cljs scm el asm s ini'],
	[PERCENT, 'tex erl hrl'],
	[BLOCK, 'css'],
	[HTML, 'html htm xml svg vue svelte plist'],
];

const signs = new Map<string, Sign>(SIGNS.flatMap(([sign, exts]) => exts.split(' ').map(e => [e, sign] as const)));

// Prose has no comments to spare, and a document may well quote a phantom comment as an example.
const PROSE = new Set(['md', 'mdx', 'markdown', 'txt', 'rst', 'adoc']);

const kindOf = (file: string): string => {
	const base = path.basename(file).toLowerCase();
	const ext = path.extname(base).slice(1);
	return ext === '' ? base : ext;
};

export const isProse = (file: string): boolean => PROSE.has(kindOf(file));

const signOf = (file: string): Sign => signs.get(kindOf(file)) ?? HASH;

// Control characters and the closing signs would let a note break out of its row.
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g');
export const cleanText = (text: string): string => text.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);

const CUT = (id: string): string => ` [cut; phantom show ${id}]`;
const CHANGED = ', code changed since';

/** `line` counts from 1. */
export type Shown = {id: string; text: string; line: number; changed: boolean};

export function row(file: string, indent: string, note: Shown): string {
	const text = note.text.length > SHOWN_MAX ? note.text.slice(0, SHOWN_MAX - 1).trimEnd() + CUT(note.id) : note.text;
	return bare(file, indent, `${note.id} (line ${note.line}${note.changed ? CHANGED : ''}): ${text}`);
}

export function bare(file: string, indent: string, text: string): string {
	const [open, close] = signOf(file);
	return `${indent}${open} ${MARK} ${text}${close}`;
}

export type Taken = {
	// Set when the row carried the id of a saved note.
	id?: string;
	// Unset for a row shown cut: the saved text stays.
	text?: string;
	// The line of the text left behind that the note stands above (its length: the line after the text).
	line: number;
};

export type Split = {text: string; taken: Taken[]; problem?: string};

const FULL = new RegExp(`^\\s*(\\{?/\\*+|<!--|//+!?|#+|--|;+|%+|\\*|"|'|REM\\b)?\\s*${MARK}\\uFE0F?\\s*(.*)$`, 'su');
// After code only behind a comment sign, and with no quote after it: the mark may be part of a string.
const TRAILING = new RegExp(`^(.*\\S)\\s+(/\\*+|<!--|//+|#+|--|;+|%+)\\s*${MARK}\\uFE0F?\\s*([^"'\`]*)$`, 'su');
const ID = /^(k[1-9][0-9]{0,8})(?: \((?:line [0-9]+)?(?:, )?(?:code changed since)?\))?:\s*(.*)$/;

const closing = (open: string | undefined): string | undefined => (open === undefined ? undefined : open.includes('/*') ? '*/' : open === '<!--' ? '-->' : undefined);

function parse(raw: string): Omit<Taken, 'line'> {
	const m = ID.exec(raw.trim());
	if (!m) return {text: cleanText(raw)};
	const id = m[1] as string;
	const text = m[2] as string;
	return text.endsWith(CUT(id).trimStart()) ? {id} : {id, text: cleanText(text)};
}

/**
 * Takes the phantom comments out of a text the model wrote. `kept` holds lines that are in the file on disk as they
 * are: the mark in them is the file's own.
 */
export function split(text: string, kept: ReadonlySet<string> = new Set()): Split {
	if (!text.includes(MARK)) return {text, taken: []};
	const out: string[] = [];
	const taken: Taken[] = [];
	// A phantom row is shown after a bare CR (see view in notes.ts), so a copy of one may carry it.
	const lines = text.replace(/\r(?![\n])/g, '\n').split('\n');
	let run: Taken | undefined;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] as string;
		const eol = line.endsWith('\r') ? '\r' : '';
		const own = eol === '' ? line : line.slice(0, -1);
		if (!own.includes(MARK) || kept.has(own)) {
			out.push(line);
			run = undefined;
			continue;
		}
		const full = FULL.exec(own);
		const m = full ?? TRAILING.exec(own);
		if (!m) {
			out.push(line);
			run = undefined;
			continue;
		}
		const end = closing(full ? full[1] : (m[2] as string));
		let body = (full ? m[2] : m[3]) as string;
		if (end !== undefined) {
			while (!body.includes(end)) {
				i++;
				if (i >= lines.length) return {text, taken: [], problem: `A phantom comment is not closed with ${end}`};
				body += ` ${(lines[i] as string).trim()}`;
			}
			const rest = body.slice(body.indexOf(end) + end.length).replace(/^\s*\}/, '').trim();
			if (rest !== '') return {text, taken: [], problem: `Put the code after a phantom comment (${end}) on a line of its own`};
			body = body.slice(0, body.indexOf(end));
		}
		const note = parse(body);
		if (!full) {
			out.push((m[1] as string) + eol);
			if (note.text !== '') taken.push({...note, line: out.length - 1});
			run = undefined;
			continue;
		}
		// Rows without an id right under each other are one note, wrapped.
		if (run && note.id === undefined && run.text !== undefined) {
			run.text = cleanText(`${run.text} ${note.text ?? ''}`);
			continue;
		}
		if (note.text === '') continue;
		run = {...note, line: out.length};
		taken.push(run);
	}
	return {text: out.join('\n'), taken};
}
