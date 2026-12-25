import path from 'node:path';
import {fileURLToPath} from 'node:url';
import type {ModulePlugin} from '../../../src/api.js';
import {createPhantomCommand} from './commands.js';
import {accessReader} from './deps/project.js';
import {resolvePolicy} from './deps/rules.js';
import {phantomNotes} from './public.js';

// yena's checkout, the first root of the rules.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const plugin: ModulePlugin = host => {
	const reader = accessReader(host.dataDir);
	return [
		createPhantomCommand({
			notes: phantomNotes(host.dataDir, host.log),
			access: () => reader.read(),
			denied: async () => {
				const policy = await resolvePolicy({provider: 'phantom', dataDir: host.dataDir, projectDir: ROOT, projects: reader});
				return policy.deny;
			},
		}),
	];
};

export default plugin;
