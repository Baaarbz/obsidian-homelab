/**
 * A minimal CouchDB client. The HTTP function is injected: Obsidian's
 * `requestUrl` in the plugin, a fake in tests. No Obsidian imports here.
 */
import type { Claim, InboxDoc, InboxStore } from './inbox';

export interface HttpRequest {
	url: string;
	method: 'GET' | 'PUT' | 'DELETE';
	headers: Record<string, string>;
	body?: string;
}

export interface HttpResponse {
	status: number;
	json: unknown;
}

export type Http = (request: HttpRequest) => Promise<HttpResponse>;

export class CouchError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
		this.name = 'CouchError';
	}
}

export interface Credentials {
	server: string;
	username: string;
	password: string;
}

/** Basic auth that survives non-ASCII passwords, which plain `btoa` rejects. */
export function basicAuth(username: string, password: string): string {
	const bytes = new TextEncoder().encode(`${username}:${password}`);
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return `Basic ${btoa(binary)}`;
}

/** The server must be an https:// origin: the phones only trust the Homelab CA over TLS. */
export function checkServer(value: string): string | null {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return null;
	}
	if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
	return url.origin + url.pathname.replace(/\/+$/, '');
}

function explain(status: number, database: string): string {
	if (status === 401) return 'CouchDB refused the user name or password';
	if (status === 403) return `this CouchDB user may not open ${database}`;
	if (status === 404) return `database ${database} does not exist`;
	return `CouchDB answered ${status}`;
}

export class CouchDatabase {
	private readonly base: string;
	private readonly headers: Record<string, string>;

	constructor(credentials: Credentials, readonly name: string, private readonly http: Http) {
		const server = checkServer(credentials.server);
		if (!server) throw new Error('the server address must start with https://');
		this.base = `${server}/${encodeURIComponent(name)}`;
		this.headers = {
			Accept: 'application/json',
			Authorization: basicAuth(credentials.username, credentials.password),
		};
	}

	private async send(method: HttpRequest['method'], path: string, body?: unknown): Promise<HttpResponse> {
		const headers = { ...this.headers };
		if (body !== undefined) headers['Content-Type'] = 'application/json';
		return this.http({
			url: this.base + path,
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	}

	private fail(response: HttpResponse): never {
		throw new CouchError(explain(response.status, this.name), response.status);
	}

	/** Checks that the database exists and these credentials may read it. */
	async check(): Promise<void> {
		const response = await this.send('GET', '');
		if (response.status !== 200) this.fail(response);
	}

	async allDocs<T>(): Promise<T[]> {
		const response = await this.send('GET', '/_all_docs?include_docs=true');
		if (response.status !== 200) this.fail(response);
		const rows = (response.json as { rows?: { id: string; doc?: T }[] }).rows ?? [];
		return rows.filter((row) => !row.id.startsWith('_design/') && row.doc).map((row) => row.doc as T);
	}

	/** Saves a document. Returns its new revision, or null on a conflict (409). */
	async put<T extends { _id: string }>(doc: T): Promise<string | null> {
		const response = await this.send('PUT', `/${encodeURIComponent(doc._id)}`, doc);
		if (response.status === 409) return null;
		if (response.status !== 200 && response.status !== 201) this.fail(response);
		return (response.json as { rev: string }).rev;
	}

	/** Deletes a document. A document that is already gone counts as deleted. */
	async remove(id: string, rev: string): Promise<void> {
		const response = await this.send('DELETE', `/${encodeURIComponent(id)}?rev=${encodeURIComponent(rev)}`);
		if (response.status === 404) return;
		if (response.status !== 200 && response.status !== 202) this.fail(response);
	}
}

export class CouchInbox implements InboxStore {
	constructor(private readonly database: CouchDatabase) {}

	list(): Promise<InboxDoc[]> {
		return this.database.allDocs<InboxDoc>();
	}

	claim(doc: InboxDoc, claim: Claim): Promise<string | null> {
		return this.database.put({ ...doc, claim });
	}

	remove(id: string, rev: string): Promise<void> {
		return this.database.remove(id, rev);
	}
}
