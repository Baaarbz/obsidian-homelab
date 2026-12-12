import { describe, expect, it } from 'vitest';
import {
	CLAIM_TIMEOUT_MS, NOTE_TYPE, alternativePath, checkNotePath, processInbox,
	type Claim, type InboxDoc, type InboxStore, type NoteWriter,
} from '../src/inbox';

const NOW = 1_800_000_000_000;

class FakeStore implements InboxStore {
	docs: InboxDoc[];
	removed: string[] = [];
	conflicts = new Set<string>();

	constructor(docs: InboxDoc[]) {
		this.docs = docs;
	}

	async list(): Promise<InboxDoc[]> {
		return this.docs.map((doc) => ({ ...doc }));
	}

	async claim(doc: InboxDoc, claim: Claim): Promise<string | null> {
		if (this.conflicts.has(doc._id)) return null;
		const stored = this.docs.find((item) => item._id === doc._id);
		if (!stored) return null;
		stored.claim = claim;
		stored._rev = `${Number(stored._rev.split('-')[0]) + 1}-x`;
		return stored._rev;
	}

	async remove(id: string, rev: string): Promise<void> {
		const stored = this.docs.find((item) => item._id === id);
		if (!stored || stored._rev !== rev) throw new Error('stale revision');
		this.docs = this.docs.filter((item) => item._id !== id);
		this.removed.push(id);
	}
}

class FakeWriter implements NoteWriter {
	files = new Map<string, string>();

	async read(path: string): Promise<string | null> {
		return this.files.get(path) ?? null;
	}

	async create(path: string, content: string): Promise<void> {
		if (this.files.has(path)) throw new Error('exists');
		this.files.set(path, content);
	}
}

function note(id: string, path: unknown, content: unknown = 'Hello', extra: Partial<InboxDoc> = {}): InboxDoc {
	return { _id: id, _rev: '1-a', type: NOTE_TYPE, path, content, ...extra };
}

describe('checkNotePath', () => {
	it.each(['Inbox/Idea.md', 'Idea.md', 'Trips/2026/Lisbon notes.md', 'Ñandú/Ideas ✈︎.md'])('accepts %s', (path) => {
		expect(checkNotePath(path)).toEqual({ path });
	});

	it.each([
		[undefined, 'missing'], ['', 'missing'], ['Idea.txt', '.md'], ['/Idea.md', 'empty folder'],
		['Inbox//Idea.md', 'empty folder'], ['../Idea.md', 'hidden'], ['Inbox/../../Idea.md', 'hidden'],
		['.obsidian/plugins/x.md', 'hidden'], ['Inbox/.hidden.md', 'hidden'], ['Inbox\\Idea.md', 'characters'],
		['C:Idea.md', 'characters'], [' Inbox/Idea.md', 'spaces'], ['Inbox/.md', 'hidden'],
		[`${'a'.repeat(300)}.md`, 'too long'],
	])('refuses %j', (path, reason) => {
		const result = checkNotePath(path);
		expect('reason' in result && result.reason).toContain(reason);
	});
});

describe('alternativePath', () => {
	it('numbers the file name, not the folder', () => {
		expect(alternativePath('Inbox/Idea.md', 2)).toBe('Inbox/Idea 2.md');
	});
});

describe('processInbox', () => {
	it('creates the note, then removes the document with the claimed revision', async () => {
		const store = new FakeStore([note('a', 'Inbox/Idea.md', '# Idea')]);
		const writer = new FakeWriter();
		const result = await processInbox(store, writer, 'mac', () => NOW);
		expect(result).toEqual({ created: ['Inbox/Idea.md'], busy: 0, rejected: [] });
		expect(writer.files.get('Inbox/Idea.md')).toBe('# Idea');
		expect(store.docs).toEqual([]);
	});

	it('does not duplicate a note an earlier run already wrote', async () => {
		const store = new FakeStore([note('a', 'Idea.md', 'same')]);
		const writer = new FakeWriter();
		writer.files.set('Idea.md', 'same');
		const result = await processInbox(store, writer, 'mac', () => NOW);
		expect(result.created).toEqual(['Idea.md']);
		expect([...writer.files.keys()]).toEqual(['Idea.md']);
		expect(store.removed).toEqual(['a']);
	});

	it('never overwrites a different note with the same name', async () => {
		const store = new FakeStore([note('a', 'Idea.md', 'new')]);
		const writer = new FakeWriter();
		writer.files.set('Idea.md', 'mine');
		writer.files.set('Idea 2.md', 'also mine');
		const result = await processInbox(store, writer, 'mac', () => NOW);
		expect(result.created).toEqual(['Idea 3.md']);
		expect(writer.files.get('Idea.md')).toBe('mine');
		expect(writer.files.get('Idea 3.md')).toBe('new');
	});

	it('leaves invalid documents in the inbox and says why', async () => {
		const store = new FakeStore([note('a', '.obsidian/x.md'), note('b', 'Ok.md', 42)]);
		const writer = new FakeWriter();
		const result = await processInbox(store, writer, 'mac', () => NOW);
		expect(result.rejected.map((item) => item.id)).toEqual(['a', 'b']);
		expect(writer.files.size).toBe(0);
		expect(store.docs).toHaveLength(2);
	});

	it('ignores documents of other types', async () => {
		const store = new FakeStore([{ _id: 'other', _rev: '1-a', type: 'something-else', path: 'X.md', content: 'x' }]);
		const result = await processInbox(store, new FakeWriter(), 'mac', () => NOW);
		expect(result).toEqual({ created: [], busy: 0, rejected: [] });
		expect(store.docs).toHaveLength(1);
	});

	it('skips a note another device claimed a moment ago', async () => {
		const store = new FakeStore([note('a', 'Idea.md', 'x', { claim: { device: 'iphone', at: NOW - 1000 } })]);
		const writer = new FakeWriter();
		const result = await processInbox(store, writer, 'mac', () => NOW);
		expect(result.busy).toBe(1);
		expect(writer.files.size).toBe(0);
	});

	it('takes over a claim that was abandoned', async () => {
		const store = new FakeStore([note('a', 'Idea.md', 'x', { claim: { device: 'iphone', at: NOW - CLAIM_TIMEOUT_MS - 1 } })]);
		const result = await processInbox(store, new FakeWriter(), 'mac', () => NOW);
		expect(result.created).toEqual(['Idea.md']);
	});

	it('resumes its own claim after a crash', async () => {
		const store = new FakeStore([note('a', 'Idea.md', 'x', { claim: { device: 'mac', at: NOW - 1000 } })]);
		const result = await processInbox(store, new FakeWriter(), 'mac', () => NOW);
		expect(result.created).toEqual(['Idea.md']);
	});

	it('backs off when another device wins the claim', async () => {
		const store = new FakeStore([note('a', 'Idea.md')]);
		store.conflicts.add('a');
		const writer = new FakeWriter();
		const result = await processInbox(store, writer, 'mac', () => NOW);
		expect(result.busy).toBe(1);
		expect(writer.files.size).toBe(0);
	});
});
