/**
 * Builds sample-vault/: a throwaway Obsidian vault with many note shapes and attachment types,
 * plus pre-locked files for the M0 behaviour checks (docs/superpowers/plans/2026-12-26-stillcrypt-roadmap.md).
 *
 *   npm run sample-vault [-- <output-dir>]     (default: sample-vault)
 *
 * Output is deterministic: running it twice gives byte-identical files. The output folder's
 * .obsidian/ (your Obsidian settings) is kept; everything else is rewritten.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { CONFIG_PATH, serializeConfig, type VaultConfig } from '../src/core/config/config';
import { computeCheck, deriveVaultKeys, type KdfParams } from '../src/core/crypto/keys';
import { encryptFile } from '../src/core/file-codec';
import { utf8Encode } from '../src/core/format/bytes';
import { buildFooter } from '../src/core/footer/footer';

const SAMPLE_PASSWORD = 'stillcrypt sample password';
/** Fixed so regenerating gives identical bytes. A real vault's salt is random. */
const SAMPLE_KDF: KdfParams = { salt: utf8Encode('stillcrypt-demo!'), iterations: 600_000 };

const out = resolve(process.argv[2] ?? 'sample-vault');

function put(rel: string, data: Uint8Array | string): void {
	const path = join(out, rel);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
}

function clean(): void {
	mkdirSync(out, { recursive: true });
	for (const name of readdirSync(out)) {
		if (name !== '.obsidian') rmSync(join(out, name), { recursive: true, force: true });
	}
}

// --- attachments, generated so the repo carries no binary blobs -----------------------------

function png(width: number, height: number): Uint8Array {
	const chunk = (type: string, data: Uint8Array) => {
		const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
		const len = Buffer.alloc(4);
		len.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(body));
		return Buffer.concat([len, body, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
	const rows = Buffer.alloc((width * 3 + 1) * height);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const o = y * (width * 3 + 1) + 1 + x * 3;
			const ring = Math.hypot(x - width / 2, y - height / 2) < width / 3;
			rows.set(ring ? [72, 118, 255] : [(x * 255) / width, (y * 255) / height, 160], o);
		}
	}
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		chunk('IHDR', ihdr),
		chunk('IDAT', deflateSync(rows, { level: 9 })),
		chunk('IEND', new Uint8Array(0)),
	]);
}

function pdf(text: string): string {
	const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
	const objects = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		'<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
		`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
		'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
	];
	let body = '%PDF-1.4\n';
	const offsets = objects.map((obj, i) => {
		const at = body.length;
		body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
		return at;
	});
	const xref = body.length;
	body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	body += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
	body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return body;
}

function wav(seconds: number, hz: number): Uint8Array {
	const rate = 8000;
	const samples = Math.round(seconds * rate);
	const buf = Buffer.alloc(44 + samples * 2);
	buf.write('RIFF', 0, 'ascii');
	buf.writeUInt32LE(36 + samples * 2, 4);
	buf.write('WAVEfmt ', 8, 'ascii');
	buf.writeUInt32LE(16, 16);
	buf.writeUInt16LE(1, 20); // PCM
	buf.writeUInt16LE(1, 22); // mono
	buf.writeUInt32LE(rate, 24);
	buf.writeUInt32LE(rate * 2, 28);
	buf.writeUInt16LE(2, 32);
	buf.writeUInt16LE(16, 34);
	buf.write('data', 36, 'ascii');
	buf.writeUInt32LE(samples * 2, 40);
	for (let i = 0; i < samples; i++) buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 8000), 44 + i * 2);
	return buf;
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120" viewBox="0 0 200 120">
  <rect x="10" y="10" width="180" height="100" rx="12" fill="#4876ff"/>
  <text x="100" y="68" font-family="sans-serif" font-size="20" fill="#fff" text-anchor="middle">StillCrypt</text>
</svg>
`;

// --- notes ---------------------------------------------------------------------------------

const README = `# StillCrypt sample vault

A throwaway vault for trying StillCrypt by hand. Open this folder in Obsidian with **Open folder as vault**. Regenerate it any time with \`npm run sample-vault\`; your \`.obsidian/\` settings are kept.

The locked samples use the password **${SAMPLE_PASSWORD}**. It's only for this sample; a real vault's password is yours and never written down.

## What's here

- [[Home]] links to everything, in every link style Obsidian supports.
- [[Alice]] has a heading and a block ID to link to; [[Project X]] has properties with links and tags.
- \`Notes/\` has a Windows line-endings note, a note with a byte-order mark, mixed scripts, and a note that opts out of the footer.
- \`Public/\` is the kind of folder you'd exclude from encryption; \`stillcrypt.json\` does exactly that.
- \`Canvas/\` and \`Bases/\` hold non-Markdown files with links inside.
- \`attachments/\` has PNG, PDF, SVG, WAV and CSV files.
- \`M0 checks/\` has files already locked by StillCrypt, for the checks below.
- \`Footer check/\` has locked copies of Home and Project X, for check 7.

## M0 checks

Record pass or fail for each:

1. **Footer links reach the graph.** Open the graph view. [[M0 checks/Locked note]] should link to [[M0 checks/Other]] and show the tag #m0tag. Both come only from its footer.
2. **The encrypted block adds nothing.** The graph and the tag pane show no other links or tags from the locked notes.
3. **Renames update the footer.** Rename \`M0 checks/Other\` to \`Other 2\` in Obsidian. The footer line of \`Locked note\` should change to \`[[Other 2]]\`.
4. **Markdown-style footer links count.** [[M0 checks/Markdown link footer]] has the footer \`[](Other.md)\`. It should link to Other in the graph, and update when Other is renamed.
5. **A file swap counts as an edit, not a delete.** With Obsidian open, run this in a terminal from this folder:

   \`\`\`sh
   mkdir -p .stillcrypt/staging
   printf '# Swap target\\n\\nReplaced by a rename from .stillcrypt/staging/0 (check 5).\\n' > .stillcrypt/staging/0
   mv .stillcrypt/staging/0 "M0 checks/Swap target.md"
   \`\`\`

   Obsidian should show the new content of Swap target. [[M0 checks/Swap target]] keeps its backlink from Home, and nothing is reported deleted.
6. **Close, replace, reopen.** Open \`M0 checks/Other\` in a tab, close the tab, replace the file from a terminal with \`printf 'replaced\\n' > "M0 checks/Other.md"\`, then reopen it. It should show "replaced", with no conflict prompt.
7. **Locked notes keep their outgoing links (M2).** Compare the **Outgoing links** pane of [[Home]] with [[Footer check/Home (locked)]], and of [[Footer check/Project X (plain)]] with [[Footer check/Project X (locked)]]. Each pair should list the same linked notes. Compare tags in the tag pane with the graph's **Tags** filter on. Both Project X copies have the property \`note: "see [[Daily/2026-12-26]] here"\`. Obsidian ignores a link with words around it in a property, so neither copy should list Daily.

Also note how Obsidian shows \`M0 checks/locked-image.png\`, an encrypted attachment (expected: a broken image).

To decrypt the locked samples without Obsidian, from the repository root:

\`\`\`sh
npm run build:tools
node dist/tools/stillcrypt-decrypt.mjs "sample-vault/M0 checks/Locked note.md"
\`\`\`
`;

const HOME = `---
tags: [home, index]
---
# Home

Plain link: [[Project X]]. With a display alias: [[Project X|the project]].
Heading link: [[Alice#Meeting]]. Block link: [[Alice#^a1b2]].
Markdown-style link: [the link target](Notes/Markdown%20Link%20Target.md).
Embedded image: ![[diagram.png]]
Embedded section: ![[Alice#Meeting]]
Other formats: ![[document.pdf]] ![[drawing.svg]] ![[sound.wav]] [[data.csv]]
Daily note: [[Daily/2026-12-26]]. Unicode titles: [[Notes/Unicode ☕ Café]].
M0: [[M0 checks/Swap target]]

These must NOT count as links (LNK-4): \`[[Inline Code Link]]\`, https://obsidian.md
This one counts, as it does in Obsidian: %%[[Comment Link]]%%

\`\`\`js
// [[Code Block Link]] #not-a-tag
const x = 1;
\`\`\`

Tags in text: #home/nested #idea
`;

const ALICE = `# Alice

Works on [[Project X]].

## Meeting

Agreed on the budget for next quarter. ^a1b2

## Notes

Prefers async updates. #people
`;

const PROJECT_X = `---
aliases: [PX]
tags: [project, finance]
owner: "[[Alice]]"
status: active
---
# Project X

Budget lives in [[data.csv]]. Diagram: ![[diagram.png]]

- [ ] Draft plan #todo
- [x] Kick-off meeting with [[Alice]]
`;

/** Project X with a text property holding a link among words: does Obsidian count it? (M2 check 7) */
const PROJECT_X_CHECK = PROJECT_X.replace('status: active\n', 'status: active\nnote: "see [[Daily/2026-12-26]] here"\n');

const DAILY = `# 2026-12-26

- Met [[Alice]] about [[Project X]] #work/meeting
- Read [[Public/Readme for the world]]
`;

/** Plain notes and files of the sample vault, keyed by vault path. Also the footer golden fixtures' source. */
export const SAMPLE_NOTES: Record<string, string | Uint8Array> = {
	'README.md': README,
	'Home.md': HOME,
	'Alice.md': ALICE,
	'Project X.md': PROJECT_X,
	'Daily/2026-12-26.md': DAILY,
	'Notes/Markdown Link Target.md': '# Markdown link target\n\nLinked from [[Home]] with a Markdown-style link.\n',
	'Notes/Windows line endings.md': '# Windows line endings\r\n\r\nEvery line ends with CR LF. Links to [[Alice]].\r\n',
	'Notes/With BOM.md': new Uint8Array([0xef, 0xbb, 0xbf, ...utf8Encode('# With a byte-order mark\n\nStarts with EF BB BF. Links to [[Home]].\n')]),
	'Notes/Unicode ☕ Café.md':
		'# Unicode ☕ Café\n\nمرحبا שלום नमस्ते 한국어 日本語 👨‍👩‍👧 Cafe\u0301 (decomposed é)\n\nLinks to [[Home]] #unicode #नोट\n',
	'Notes/No footer.md': '---\nstillcrypt-links: false\n---\n# No footer\n\nThis note opts out of the footer (LNK-7). Links to [[Alice]] #private\n',
	'Public/Readme for the world.md': '# Readme for the world\n\nThe kind of note you would exclude from encryption. Links to [[Home]].\n',
	'Canvas/Board.canvas':
		JSON.stringify(
			{
				nodes: [
					{ id: 'a', type: 'text', text: 'Plan with [[Alice]] #canvas', x: 0, y: 0, width: 260, height: 80 },
					{ id: 'b', type: 'file', file: 'Project X.md', x: 320, y: 0, width: 260, height: 200 },
				],
				edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' }],
			},
			null,
			'\t',
		) + '\n',
	'Bases/Projects.base': 'filters:\n  and:\n    - file.hasTag("project")\nviews:\n  - type: table\n    name: Projects\n',
	'attachments/data.csv': 'quarter,budget\nQ1,1000\nQ2,1500\n',
	'attachments/drawing.svg': svg,
	'attachments/document.pdf': pdf('StillCrypt sample PDF'),
	'attachments/sound.wav': wav(0.5, 440),
	'M0 checks/Other.md': '# Other\n\nThe target of the locked note\'s footer link. Rename me for check 3.\n',
	'M0 checks/Swap target.md': '# Swap target\n\nOriginal content. Check 5 replaces this file.\n',
	'Footer check/Project X (plain).md': PROJECT_X_CHECK,
};

async function main(): Promise<void> {
	clean();
	// The line StillCrypt adds before its first operation (src/core/txn/gitignore.ts): shipped here, so
	// locking the sample vault leaves Git with nothing new to show.
	put('.gitignore', '.stillcrypt/\n');
	const diagram = png(96, 64);
	put('attachments/diagram.png', diagram);
	for (const [rel, data] of Object.entries(SAMPLE_NOTES)) put(rel, data);

	const keys = await deriveVaultKeys(SAMPLE_PASSWORD, SAMPLE_KDF);
	const config: VaultConfig = {
		version: 1,
		kdf: SAMPLE_KDF,
		check: await computeCheck(keys),
		scope: { mode: 'exclude', patterns: ['Public/**'] },
		attachments: false,
		footer: { links: true, tags: true },
	};
	put(CONFIG_PATH, serializeConfig(config));
	const lock = async (rel: string, plaintext: string | Uint8Array) => {
		const bytes = typeof plaintext === 'string' ? utf8Encode(plaintext) : plaintext;
		const footer = rel.endsWith('.md') ? buildFooter(bytes, config.footer).footer : null;
		put(rel, await encryptFile(keys, SAMPLE_KDF, rel, bytes, footer));
	};

	await lock('M0 checks/Locked note.md', '# Locked note\n\nThis text is encrypted. It links to [[Other]] and has the tag #m0tag.\n');
	await lock('M0 checks/Markdown link footer.md', '# Markdown link footer\n\nLinks to [Other](Other.md) in Markdown style.\n');
	await lock('M0 checks/locked-image.png', diagram);
	await lock('Footer check/Home (locked).md', HOME);
	await lock('Footer check/Project X (locked).md', PROJECT_X_CHECK);

	process.stdout.write(`sample vault written to ${out}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch((err: unknown) => {
	process.stderr.write(`${(err as Error).stack ?? String(err)}\n`);
	process.exit(1);
});
