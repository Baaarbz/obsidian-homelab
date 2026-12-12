import { describe, expect, it } from 'vitest';
import { CouchDatabase, CouchError, CouchInbox, basicAuth, checkServer, type HttpRequest, type HttpResponse } from '../src/couchdb';

function fakeHttp(responses: HttpResponse[]) {
	const requests: HttpRequest[] = [];
	const http = async (request: HttpRequest) => {
		requests.push(request);
		const response = responses.shift();
		if (!response) throw new Error('unexpected request');
		return response;
	};
	return { http, requests };
}

const credentials = { server: 'https://notes.homelab.home.arpa/', username: 'ana', password: 'contraseña' };

describe('checkServer', () => {
	it('keeps an https origin and drops a trailing slash', () => {
		expect(checkServer('https://notes.homelab.home.arpa/')).toBe('https://notes.homelab.home.arpa');
		expect(checkServer('https://pi.home.arpa/couch/')).toBe('https://pi.home.arpa/couch');
	});

	it.each(['http://notes.homelab.home.arpa', 'notes.homelab.home.arpa', 'https://u:p@notes.home.arpa', 'https://notes.home.arpa/?x=1', ''])(
		'refuses %j', (value) => expect(checkServer(value)).toBeNull());
});

describe('basicAuth', () => {
	it('encodes non-ASCII passwords as UTF-8', () => {
		expect(basicAuth('ana', 'contraseña')).toBe(`Basic ${Buffer.from('ana:contraseña', 'utf8').toString('base64')}`);
	});
});

describe('CouchDatabase', () => {
	it('lists documents without design documents, authenticated', async () => {
		const { http, requests } = fakeHttp([{ status: 200, json: { rows: [
			{ id: '_design/x', doc: { _id: '_design/x' } },
			{ id: 'a', doc: { _id: 'a', _rev: '1-a' } },
		] } }]);
		const docs = await new CouchDatabase(credentials, 'notes-shared-inbox', http).allDocs();
		expect(docs).toEqual([{ _id: 'a', _rev: '1-a' }]);
		expect(requests[0]?.url).toBe('https://notes.homelab.home.arpa/notes-shared-inbox/_all_docs?include_docs=true');
		expect(requests[0]?.headers.Authorization).toBe(basicAuth('ana', 'contraseña'));
	});

	it('encodes document ids and reports conflicts as null', async () => {
		const { http, requests } = fakeHttp([{ status: 409, json: { error: 'conflict' } }]);
		const rev = await new CouchDatabase(credentials, 'inbox', http).put({ _id: 'a/b c' });
		expect(rev).toBeNull();
		expect(requests[0]?.url).toBe('https://notes.homelab.home.arpa/inbox/a%2Fb%20c');
		expect(requests[0]?.headers['Content-Type']).toBe('application/json');
	});

	it('explains refused credentials and missing databases', async () => {
		const { http } = fakeHttp([{ status: 401, json: null }, { status: 404, json: null }]);
		const database = new CouchDatabase(credentials, 'inbox', http);
		await expect(database.check()).rejects.toThrow('user name or password');
		await expect(database.check()).rejects.toBeInstanceOf(CouchError);
	});

	it('treats deleting a document that is already gone as done', async () => {
		const { http, requests } = fakeHttp([{ status: 404, json: null }]);
		await new CouchDatabase(credentials, 'inbox', http).remove('a', '2-b');
		expect(requests[0]).toMatchObject({ method: 'DELETE', url: 'https://notes.homelab.home.arpa/inbox/a?rev=2-b' });
	});

	it('refuses a plain http server', () => {
		expect(() => new CouchDatabase({ ...credentials, server: 'http://x' }, 'inbox', fakeHttp([]).http)).toThrow('https://');
	});
});

describe('CouchInbox', () => {
	it('claims by saving the document with its current revision', async () => {
		const { http, requests } = fakeHttp([{ status: 201, json: { ok: true, rev: '2-b' } }]);
		const inbox = new CouchInbox(new CouchDatabase(credentials, 'inbox', http));
		const rev = await inbox.claim({ _id: 'a', _rev: '1-a', path: 'X.md' }, { device: 'mac', at: 5 });
		expect(rev).toBe('2-b');
		expect(JSON.parse(requests[0]?.body ?? '')).toEqual({ _id: 'a', _rev: '1-a', path: 'X.md', claim: { device: 'mac', at: 5 } });
	});
});
