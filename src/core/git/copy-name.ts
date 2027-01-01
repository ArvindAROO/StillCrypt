/**
 * The name of a conflict copy (design section 12, M5b decisions): `<name> (remote conflict)<.ext>` in the same
 * folder, then `(remote conflict 2)`, 3, ... when that is taken. The extension is the part from the last dot of
 * the file name, unless the name starts with that dot (`.gitignore`).
 */
export async function copyName(path: string, taken: (p: string) => Promise<boolean>): Promise<string> {
	const slash = path.lastIndexOf('/');
	const dir = path.slice(0, slash + 1);
	const name = path.slice(slash + 1);
	const dot = name.lastIndexOf('.');
	const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
	for (let n = 1; ; n++) {
		const candidate = `${dir}${stem} (remote conflict${n === 1 ? '' : ` ${n}`})${ext}`;
		if (!(await taken(candidate))) return candidate;
	}
}
