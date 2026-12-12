import { Notice, Plugin, TFile, TFolder, normalizePath, requestUrl } from 'obsidian';
import { CouchDatabase, CouchInbox, type Http } from './couchdb';
import { processInbox, type InboxResult, type NoteWriter } from './inbox';
import { DEFAULT_SETTINGS, HomelabSettingTab, type HomelabSettings } from './settings';

const DEVICE_KEY = 'homelab-device';

/** Obsidian's own HTTP client: no CORS, and it trusts what the device trusts. */
const http: Http = async (request) => {
	const response = await requestUrl({ ...request, throw: false });
	let json: unknown = null;
	try {
		json = response.json;
	} catch {
		// Not JSON, for example an HTML error page from a proxy.
	}
	return { status: response.status, json };
};

export default class HomelabPlugin extends Plugin {
	settings: HomelabSettings = { ...DEFAULT_SETTINGS };
	private inboxTimer: number | null = null;
	private inboxRunning = false;

	async onload(): Promise<void> {
		await this.loadSettings();
		this.addSettingTab(new HomelabSettingTab(this.app, this));
		this.addCommand({
			id: 'check-connection',
			name: 'Check connection',
			callback: () => this.checkConnection(),
		});
		this.addCommand({
			id: 'process-inbox',
			name: 'Bring in notes from the inbox',
			callback: () => this.runInbox(true),
		});
		this.app.workspace.onLayoutReady(() => {
			this.scheduleInbox();
			void this.runInbox(false);
		});
		// iOS pauses Obsidian in the background: check again when it comes back.
		this.registerDomEvent(document, 'visibilitychange', () => {
			if (document.visibilityState === 'visible') void this.runInbox(false);
		});
	}

	async loadSettings(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<HomelabSettings> | null) };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	/** A random id per device and vault, kept out of the vault so devices never share it. */
	private device(): string {
		let id = this.app.loadLocalStorage(DEVICE_KEY) as string | null;
		if (!id) {
			id = crypto.randomUUID();
			this.app.saveLocalStorage(DEVICE_KEY, id);
		}
		return id;
	}

	private database(name: string): CouchDatabase {
		const { server, username, passwordSecret } = this.settings;
		if (!username) throw new Error('set your CouchDB user name in the Homelab settings');
		const password = passwordSecret ? this.app.secretStorage.getSecret(passwordSecret) : null;
		if (!password) throw new Error('choose your CouchDB password in the Homelab settings');
		return new CouchDatabase({ server, username, password }, name, http);
	}

	async checkConnection(): Promise<void> {
		try {
			if (!this.settings.inboxDatabase) throw new Error('set the inbox database in the Homelab settings');
			await this.database(this.settings.inboxDatabase).check();
			new Notice('Homelab: connected.');
		} catch (error) {
			new Notice(`Homelab: ${(error as Error).message}.`);
		}
	}

	scheduleInbox(): void {
		if (this.inboxTimer !== null) window.clearInterval(this.inboxTimer);
		this.inboxTimer = null;
		if (!this.settings.inboxEnabled) return;
		this.inboxTimer = this.registerInterval(window.setInterval(
			() => void this.runInbox(false), this.settings.inboxMinutes * 60 * 1000));
	}

	async runInbox(manual: boolean): Promise<void> {
		if (this.inboxRunning) return;
		if (!manual && (!this.settings.inboxEnabled || !this.settings.inboxDatabase || !this.settings.username)) return;
		this.inboxRunning = true;
		try {
			const inbox = new CouchInbox(this.database(this.settings.inboxDatabase));
			this.report(await processInbox(inbox, this.writer(), this.device()), manual);
		} catch (error) {
			// Away from home without the VPN this fails on every check; only say so when asked.
			if (manual) new Notice(`Homelab: ${(error as Error).message}.`);
			else console.warn('Homelab inbox:', error);
		} finally {
			this.inboxRunning = false;
		}
	}

	private report(result: InboxResult, manual: boolean): void {
		for (const item of result.rejected) console.warn(`Homelab inbox: left ${item.id} in the inbox: ${item.reason}`);
		const parts: string[] = [];
		if (result.created.length === 1) parts.push(`created ${result.created[0]}`);
		else if (result.created.length > 1) parts.push(`created ${result.created.length} notes`);
		if (result.rejected.length) parts.push(`${result.rejected.length} left in the inbox (see the console)`);
		if (manual && result.busy) parts.push(`${result.busy} being handled by another device`);
		if (parts.length) new Notice(`Homelab: ${parts.join('; ')}.`);
		else if (manual) new Notice('Homelab: the inbox is empty.');
	}

	private writer(): NoteWriter {
		const vault = this.app.vault;
		return {
			async read(path) {
				const file = vault.getAbstractFileByPath(normalizePath(path));
				return file instanceof TFile ? vault.read(file) : null;
			},
			async create(path, content) {
				const parts = normalizePath(path).split('/');
				for (let i = 1; i < parts.length; i++) {
					const folder = parts.slice(0, i).join('/');
					const existing = vault.getAbstractFileByPath(folder);
					if (existing === null) await vault.createFolder(folder);
					else if (!(existing instanceof TFolder)) throw new Error(`${folder} is a file, not a folder`);
				}
				await vault.create(normalizePath(path), content);
			},
		};
	}
}
