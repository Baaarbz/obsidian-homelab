/**
 * The Homelab inbox: notes that services on the Homelab want in the vault.
 *
 * Homelab never writes Self-hosted LiveSync's own document format. It puts a
 * small JSON document in an inbox database; this plugin creates the file with
 * the Obsidian API, and LiveSync then syncs it like any other edit.
 *
 * This module has no Obsidian imports so it can be tested on its own.
 */

export const NOTE_TYPE = 'homelab-note';
/** A claim older than this is considered abandoned by a device that crashed or went to sleep. */
export const CLAIM_TIMEOUT_MS = 10 * 60 * 1000;
export const MAX_CONTENT_LENGTH = 1_000_000;
const MAX_PATH_LENGTH = 240;
const MAX_ALTERNATIVES = 99;

export interface Claim {
	device: string;
	at: number;
}

export interface InboxDoc {
	_id: string;
	_rev: string;
	type?: unknown;
	path?: unknown;
	content?: unknown;
	claim?: Claim;
	[key: string]: unknown;
}

export interface InboxStore {
	list(): Promise<InboxDoc[]>;
	/** Saves the claim. Returns the new revision, or null if another device changed the document first. */
	claim(doc: InboxDoc, claim: Claim): Promise<string | null>;
	remove(id: string, rev: string): Promise<void>;
}

export interface NoteWriter {
	/** The file's text, or null when no file exists at that path. */
	read(path: string): Promise<string | null>;
	/** Creates the file and any missing parent folders. */
	create(path: string, content: string): Promise<void>;
}

export interface InboxResult {
	created: string[];
	/** Documents another device is handling right now. */
	busy: number;
	rejected: { id: string; reason: string }[];
}

/**
 * Accepts only a relative Markdown path inside the vault, outside hidden
 * folders such as `.obsidian`. Returns the path, or the reason it is refused.
 */
export function checkNotePath(value: unknown): { path: string } | { reason: string } {
	if (typeof value !== 'string' || value.length === 0) return { reason: 'path is missing' };
	if (value.length > MAX_PATH_LENGTH) return { reason: 'path is too long' };
	if (!value.endsWith('.md')) return { reason: 'path must end in .md' };
	if (/[\\:*?"<>|\u0000-\u001f]/.test(value)) return { reason: 'path has characters Obsidian cannot store' };
	const parts = value.split('/');
	for (const part of parts) {
		if (part === '') return { reason: 'path has an empty folder name or starts with /' };
		if (part.startsWith('.')) return { reason: 'path enters a hidden folder or file' };
		if (part !== part.trim()) return { reason: 'path has a name with leading or trailing spaces' };
	}
	if (parts[parts.length - 1] === '.md') return { reason: 'file name is empty' };
	return { path: value };
}

/** `Inbox/Idea.md` -> `Inbox/Idea 2.md`, `Inbox/Idea 3.md`, ... */
export function alternativePath(path: string, attempt: number): string {
	return `${path.slice(0, -'.md'.length)} ${attempt}.md`;
}

async function writeNote(writer: NoteWriter, path: string, content: string): Promise<string> {
	for (let attempt = 1; attempt <= MAX_ALTERNATIVES; attempt++) {
		const candidate = attempt === 1 ? path : alternativePath(path, attempt);
		const existing = await writer.read(candidate);
		// Same text already there: an earlier run wrote it but could not remove the document.
		if (existing === content) return candidate;
		if (existing === null) {
			await writer.create(candidate, content);
			return candidate;
		}
	}
	throw new Error(`no free file name for ${path}`);
}

export async function processInbox(store: InboxStore, writer: NoteWriter, device: string,
	now: () => number = Date.now): Promise<InboxResult> {
	const result: InboxResult = { created: [], busy: 0, rejected: [] };
	for (const doc of await store.list()) {
		if (doc.type !== NOTE_TYPE) continue;
		const checked = checkNotePath(doc.path);
		if ('reason' in checked) {
			result.rejected.push({ id: doc._id, reason: checked.reason });
			continue;
		}
		if (typeof doc.content !== 'string') {
			result.rejected.push({ id: doc._id, reason: 'content is not text' });
			continue;
		}
		if (doc.content.length > MAX_CONTENT_LENGTH) {
			result.rejected.push({ id: doc._id, reason: 'content is too large' });
			continue;
		}
		const claimed = doc.claim;
		if (claimed && claimed.device !== device && now() - claimed.at < CLAIM_TIMEOUT_MS) {
			result.busy++;
			continue;
		}
		// Claim first so two devices that open Obsidian at once do not both create the note.
		const rev = await store.claim(doc, { device, at: now() });
		if (rev === null) {
			result.busy++;
			continue;
		}
		result.created.push(await writeNote(writer, checked.path, doc.content));
		await store.remove(doc._id, rev);
	}
	return result;
}
