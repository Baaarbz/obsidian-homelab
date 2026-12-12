import { App, PluginSettingTab, SecretComponent, Setting } from 'obsidian';
import type HomelabPlugin from './main';

export interface HomelabSettings {
	server: string;
	username: string;
	/** The id of the password in Obsidian's secret storage, never the password itself. */
	passwordSecret: string;
	inboxDatabase: string;
	inboxEnabled: boolean;
	inboxMinutes: number;
}

export const DEFAULT_SETTINGS: HomelabSettings = {
	server: 'https://notes.homelab.home.arpa',
	username: '',
	passwordSecret: '',
	inboxDatabase: '',
	inboxEnabled: true,
	inboxMinutes: 5,
};

export class HomelabSettingTab extends PluginSettingTab {
	constructor(app: App, private readonly plugin: HomelabPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const settings = this.plugin.settings;
		containerEl.empty();

		new Setting(containerEl).setName('Connection').setHeading();
		new Setting(containerEl)
			.setName('Server')
			.setDesc('The Homelab CouchDB address, the same one Self-hosted LiveSync uses.')
			.addText((text) => text
				.setPlaceholder(DEFAULT_SETTINGS.server)
				.setValue(settings.server)
				.onChange(async (value) => {
					settings.server = value.trim();
					await this.plugin.saveSettings();
				}));
		new Setting(containerEl)
			.setName('User name')
			.setDesc('Your CouchDB user.')
			.addText((text) => text
				.setValue(settings.username)
				.onChange(async (value) => {
					settings.username = value.trim();
					await this.plugin.saveSettings();
				}));
		new Setting(containerEl)
			.setName('Password')
			.setDesc('Kept in Obsidian\'s secret storage on this device. It is not written to the vault.')
			.addComponent((el) => new SecretComponent(this.app, el)
				.setValue(settings.passwordSecret)
				.onChange(async (value) => {
					settings.passwordSecret = value ?? '';
					await this.plugin.saveSettings();
				}));
		new Setting(containerEl)
			.setName('Check connection')
			.addButton((button) => button
				.setButtonText('Check')
				.onClick(() => this.plugin.checkConnection()));

		new Setting(containerEl).setName('Inbox').setHeading();
		new Setting(containerEl)
			.setName('Inbox database')
			.setDesc('Notes that Homelab leaves here are created in this vault. Use the inbox of this vault, for example notes-shared-inbox.')
			.addText((text) => text
				.setValue(settings.inboxDatabase)
				.onChange(async (value) => {
					settings.inboxDatabase = value.trim();
					await this.plugin.saveSettings();
				}));
		new Setting(containerEl)
			.setName('Check the inbox automatically')
			.setDesc('When Obsidian opens and then every few minutes while it stays open.')
			.addToggle((toggle) => toggle
				.setValue(settings.inboxEnabled)
				.onChange(async (value) => {
					settings.inboxEnabled = value;
					await this.plugin.saveSettings();
					this.plugin.scheduleInbox();
				}));
		new Setting(containerEl)
			.setName('Minutes between checks')
			.addSlider((slider) => slider
				.setLimits(1, 60, 1)
				.setValue(settings.inboxMinutes)
				.setDynamicTooltip()
				.onChange(async (value) => {
					settings.inboxMinutes = value;
					await this.plugin.saveSettings();
					this.plugin.scheduleInbox();
				}));
	}
}
