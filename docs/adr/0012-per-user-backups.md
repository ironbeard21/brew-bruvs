# 0012. Per-user backups, encrypted so only the user can read them

- Status: Proposed
- Date: 2026-12-03

## Context

Release 1.1 lets each user back up their own data and restore it later (#106). The admin's whole-server `pg_dump` backup already exists, but a user can't take their data elsewhere, and can't protect it from a server failure the admin doesn't recover from.

The maintainer decided:

- Backups go to the user's own disk or to Google Drive, iCloud Drive, Dropbox or OneDrive.
- Both manual and scheduled backups are in.
- The user's server may hold their cloud tokens. Users sharing a server must never reach each other's backups or tokens.
- Each admin registers their own OAuth apps with the providers, following a guide.
- Users must acknowledge that losing their passphrase and recovery key means losing their backups.

Scheduled backups run while the user is offline, so the server must be able to write a backup without the user present. It should still never be able to read one. Apple gives servers no API to iCloud Drive; only the iOS or macOS app can write there.

## Decision

**Archive format.** A backup is a standard zip, encrypted with [age](https://age-encryption.org) and named `brew-bruvs-backup-<date>.zip.age`. Inside the zip:

- `manifest.json`: the format version, the server version, when it was made, and the object counts
- one JSON file per object type, in SI units as stored
- recipes as BeerJSON
- uploaded images (such as labels) as files

It contains everything the user owns, plus a brewery's data where the user is an Owner. It never contains passwords, sessions, device or webhook secrets, cloud tokens, AI keys or shipping addresses. Restore accepts every earlier format version.

**Backup keys.** Each user has an X25519 key pair, made on their device when they set up backups.

- The server stores the public key and encrypts every archive to it. It can write backups but can't read them.
- The private key is encrypted with the user's passphrase (age's scrypt recipient) and stored on the server, so any of the user's devices can restore with the passphrase.
- The private key is also shown once as a recovery key to save or print.
- Restoring decrypts on the user's device. The server never sees the private key or the passphrase.

**The acknowledgement.** Before the first backup, the user must tick: "Keep this passphrase or recovery key if you want to recover your backups. Without them, no one, including the server admin, can restore your data." The text version and the time are recorded.

**Cloud tokens.**

- Each token is encrypted with AES-256-GCM under a per-user data key, with a random 96-bit nonce and the user id and provider as associated data.
- Each data key is wrapped by the server master key.
- The master key is a keyring from the environment, never the database (`BACKUP_KEYS=v2:<base64>,v1:<base64>`). The first key wraps; any listed key unwraps.
- A copy of the database or of a `pg_dump` therefore holds no usable token.
- Tokens are never logged, exported or federated. Disconnecting revokes the token at the provider.

**Scopes.** Each provider is limited to the app's own folder: Google `drive.file`, Dropbox "App folder" and OneDrive `Files.ReadWrite.AppFolder`. A leaked token reaches only a folder of archives it can't decrypt.

**Where backups run.**

- **The server** runs scheduled backups to Google Drive, Dropbox and OneDrive, keeping the last N in each.
- **The iPhone app** runs scheduled backups to iCloud Drive, using iOS background tasks. iOS decides when they run, so they are "roughly" on schedule.
- **Manual backup and restore** go through the system file picker on phones (which reaches local storage and every installed cloud app) and through a download and upload on the web.

**Isolation.**

- Backup keys, acknowledgements, cloud connections and backup runs are visible only to their owning user.
- They are enforced by `can()` and by row-level security (ADR-0011). A brewery role grants nothing.
- Each user has their own data key and key pair, so even a mistakenly shared archive or token row is useless to another user.

**Rotation.**

- **New passphrase:** re-encrypts the private key only. Old backups still open.
- **New key pair:**
  - New backups use the new key.
  - Earlier private keys are kept, encrypted under the new one, so older backups still restore.
  - The recovery key covers all of them.
- **New master key:**
  - The admin adds it at the front of `BACKUP_KEYS`.
  - On start, the server re-wraps every data key onto it.
  - Once that is done, the admin removes the old key.
- **New per-user data key:** the user's tokens are re-encrypted. They are small, so this is immediate.

**Libraries.**

- [`age-encryption`](https://github.com/FiloSottile/typage) by age's author: BSD-3-Clause, and its `@noble` and `@scure` dependencies are MIT. It runs in Node and in the Expo app.
- Node's built-in `crypto` for AES-GCM.
- A zip library chosen in the implementation PR, under an AGPL-compatible licence.

## Consequences

- **What's protected.** A user's backups can be read only with their passphrase or recovery key: not by other users, the server, the admin or the cloud provider.
- **No lock-in.** Users can decrypt a backup with the free `age` tool, without Brew-Bruvs, and get a plain zip.
- **Lost keys are final.** A lost passphrase together with a lost recovery key loses the backups for good. The acknowledgement makes that explicit.
- **What remains.** The admin of the user's own server holds the master key, so they could use a token. That token only reaches the app folder, which holds archives they can't read. Admins already hold the user's live data, so this adds no new exposure.
- **Work for admins.** Admins must register OAuth apps with Google, Dropbox and Microsoft to offer those targets. `docs/backups.md` walks through it, and a provider without an app isn't offered. Admins also keep `BACKUP_KEYS` safe and backed up with `.env`: without it, scheduled cloud backups stop until users reconnect.
- **iCloud.** Scheduled iCloud backups depend on the iPhone app being installed and iOS running background tasks. They need the iCloud entitlement in the EAS build.
- **Formats are permanent.** New object types must be added to the archive format and to restore, with a version bump. Old versions must keep restoring.
- **Tests.**
  - Parity tests prove user2 is refused every backup action on user1's data, through the API and straight against the database.
  - Golden archives from each format version must keep restoring.
  - Provider tests use recorded responses only.
