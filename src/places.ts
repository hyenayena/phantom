import {realpath} from 'node:fs/promises';
import path from 'node:path';
import {isProjectName, type ProjectAccess} from './deps/project.js';

// The project module's folder of git worktrees inside a project (its README, "Worktrees").
const WORKTREES = '.yena-worktrees';

/** A file of a project: the same `rel` in its folder, its git worktrees and its stages, so they share the notes. */
export type Place = {project: string; root: string; rel: string; file: string};

const inside = (p: string, dir: string): string | undefined => {
	const rel = path.relative(dir, p);
	return rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? undefined : rel;
};

const real = (p: string): Promise<string> => realpath(p).catch(() => p);

export async function placeOf(file: string, access: ProjectAccess | undefined): Promise<Place | undefined> {
	const workplace = access?.roots[0];
	if (!access || workplace === undefined) return undefined;
	const target = await real(path.resolve(file));
	for (const s of access.stages ?? []) {
		const root = await real(s.path);
		const rel = inside(target, root);
		if (rel !== undefined) return {project: s.project, root, rel, file: target};
	}
	const base = await real(workplace);
	const rel = inside(target, base);
	if (rel === undefined) return undefined;
	const [project, ...rest] = rel.split(path.sep) as [string, ...string[]];
	if (!isProjectName(project) || rest.length === 0) return undefined;
	const tree = rest[0] === WORKTREES && rest.length > 2 ? rest.splice(0, 2) : [];
	return {project, root: path.join(base, project, ...tree), rel: rest.join('/'), file: target};
}
