# Homelab for Obsidian

An Obsidian plugin that connects a vault to a private
[Homelab](https://github.com/Baaarbz/homelab) through the same CouchDB that
[Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync) uses to
sync the vault. It runs on desktop and on iPhone/iPad.

What it does today:

- **Inbox.** Services on the Homelab leave notes as small JSON documents in an
  inbox database. The plugin creates each one as a Markdown file in the vault
  with the Obsidian API, and LiveSync then syncs it like any other edit.
  Homelab never writes LiveSync's own document format.

Planned: a Homelab status panel and Viaj-in trips, both read from CouchDB.

## Install

The plugin is not in the community directory. Install it with
[BRAT](https://github.com/TfTHacker/obsidian42-brat) on every device:

1. Settings → Community plugins: turn off Restricted mode and install BRAT.
2. BRAT → Add beta plugin → `Baaarbz/obsidian-homelab`, choose the latest
   version, and enable **Homelab**.
3. Settings → Homelab:
   - **Server**: `https://notes.homelab.home.arpa` (the device must trust the
     Homelab certificate, as LiveSync already requires).
   - **User name** and **Password**: your CouchDB account. The password goes
     to Obsidian's secret storage on that device, not into the vault.
   - **Inbox database**: the inbox of this vault, for example
     `notes-shared-inbox` for the shared vault.
   - **Check** confirms the connection.

Away from home, connect the WireGuard VPN first. The plugin checks the inbox
when Obsidian opens, when it comes back to the foreground, and every few
minutes while it stays open. *Bring in notes from the inbox* runs it now.

## Inbox documents

One document per note, in a database the plugin's user may read and write:

```json
{
  "_id": "any unique id",
  "type": "homelab-note",
  "path": "Inbox/2026-12-12 Idea.md",
  "content": "# Idea\n\nText in Markdown.\n"
}
```

- `path` is relative to the vault, ends in `.md`, and never enters a hidden
  folder such as `.obsidian`. Missing folders are created.
- An existing file is never overwritten: the note becomes `Idea 2.md`,
  `Idea 3.md`, and so on. The same text at the same path counts as done.
- A document that breaks these rules stays in the inbox and the plugin logs
  why in the developer console.
- To stop two devices that open at the same moment from both creating the
  note, a device first saves a `claim` (`{device, at}`) on the document. A
  claim older than ten minutes is taken over. After the file exists the
  document is deleted.

## Develop

Node 22 or later.

```bash
npm ci
npm test          # unit tests
npm run build     # type check and production main.js
npm run dev       # rebuild on change
```

Work in a separate development vault, never in a synced one: link or copy
`main.js` and `manifest.json` into `<dev vault>/.obsidian/plugins/homelab/`.
On iPhone, Safari's Web Inspector on a Mac shows the console.

## Release

1. Bump `version` in `manifest.json` and `package.json`, and add it to
   `versions.json` with its `minAppVersion`.
2. Merge, then push a tag equal to the version, without `v` (`0.1.0`).
   The release workflow tests, builds and publishes `main.js` and
   `manifest.json`; BRAT picks the release up.
