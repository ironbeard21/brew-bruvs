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
- Users must acknowledge that losing their recovery material means losing their backups.

Scheduled backups run while the user is offline, so the server must be able to write a backup without the user present. It should still never be able to read one. Apple gives servers no API to iCloud Drive; only the iOS or macOS app can write there.

A backup must also outlive the server it came from: restoring after that server is lost is the main reason to have one.

## Decision

**Archive format.** A backup is a standard zip, encrypted with [age](https://age-encryption.org) and named `brew-bruvs-backup-<date>.zip.age`. Inside the zip:

- `manifest.json`: the format version, the server version, when it was made, the key id it was encrypted to, and the object counts
- one JSON file per object type, in SI units as stored
- recipes as BeerJSON
- uploaded images (such as labels) as files

What it contains:

- Everything the user owns.
- Where the user is a brewery's Owner, that brewery's objects and the records on them, including readings and notes other members added to brewery batches. Those records name their authors by display name only.
- Never: other users' accounts or email addresses, passwords, sessions, device or webhook secrets, cloud tokens, AI keys, or shipping addresses.

Restore accepts every earlier format version.

**Backup keys.** Each user has an age X25519 identity (a key pair), made on their device when they set up backups.

- The server stores the public key and encrypts every archive to it. It can write backups but can't read them.
- When the user rotates, they get a new identity. The earlier ones are kept, because older archives were encrypted to them. A user's **key set** is every identity they have had.

**Recovery material.** Restoring after the server is gone needs the key set from outside the server. When backups are set up, and again after every rotation, the user must save one of these:

- **The recovery file.** A plain age identity file with every identity in the key set, one per line. It opens every archive with stock `age -d -i recovery.txt`, with no passphrase. It can be printed.
- **The passphrase bundle.** The same identity file, encrypted with the user's passphrase (age's scrypt recipient). Stock `age` opens it with the passphrase.

The server may also keep a copy of the passphrase bundle, so the user can restore on a new device without carrying a file. The user can decline. While the server has the copy, someone with database access can try to guess the passphrase offline. So:

- the passphrase needs a minimum strength (length and a strength estimate)
- the scrypt work factor is set above age's default, tuned so unlocking takes about a second on a phone
- the recovery file itself is random keys, so it can't be guessed

**After a rotation, earlier recovery material only opens earlier archives.** The app shows a new recovery file and bundle, says the old ones won't open new backups, and asks for the acknowledgement again.

**The acknowledgement.** Before the first backup, and after every rotation, the user must tick:

> "Save your recovery file, or your passphrase bundle and its passphrase. You need one of them to restore if this server is lost. After you change your backup key, save the new one. Without them no one, including the server admin, can restore your data. Your backups are built by this server, so they keep your data safe from other people and from your cloud provider, but not from someone who controls the server while a backup is being made."

The text version and the time are recorded.

**Who the encryption protects against.**

- **Always protected against:**
  - other users on the server
  - the cloud storage provider
  - anyone who gets an archive file
  - anyone who copies the database or a `pg_dump`

  None of them can read a backup. A stored passphrase bundle can only be attacked by guessing the passphrase.
- **An active, malicious server operator** controls the running server, so what they can and can't do depends on when they act:
  - **While a backup is being made.** The server builds each archive from plaintext data and picks the public key to encrypt to. An operator controlling it then can read that data, or encrypt to a key of their own. This is no new exposure: the same operator already holds the user's live data. Encryption doesn't protect what goes into an archive from the server that makes it.
  - **After an archive is sealed.** An archive already encrypted to the user's key stays unreadable to an operator who takes control later. That holds as long as the user's recovery material was never handled by a client the operator controls.
  - **Recovery material and restores.** The web app is served by the server, so an operator who changes its code could capture a passphrase or recovery file typed into it, or the data being restored. Keys made, and restores done, in the Brew-Bruvs app from the App Store or Play Store or with stock `age` on the user's own computer are out of the operator's reach.
  - The web app says this on the backup and restore screens.

**Cloud tokens.**

- Each token is encrypted with AES-256-GCM under a per-user data key, with a random 96-bit nonce and the user id and provider as associated data.
- Each data key is wrapped by the server's master keyring.
- The keyring comes from the environment, never the database: `SERVER_SECRET_KEYS=v2:<base64>,v1:<base64>`. The first key wraps; any listed key unwraps. It is general on purpose: ADR-0013 uses it for AI keys too.
- If `SERVER_SECRET_KEYS` isn't set, the server refuses to save any secret to the database and doesn't offer cloud targets.
- A copy of the database or of a `pg_dump` therefore holds no usable token.
- Tokens are never logged, exported or federated. Disconnecting revokes the token at the provider.

**Scopes.**

- **Dropbox** ("App folder" access) and **OneDrive** (`Files.ReadWrite.AppFolder`): the provider enforces a single app folder.
- **Google Drive** (`drive.file`): the token can reach only files the app created or the user opened or shared with it. Google doesn't confine it to one folder. Keeping backups in one "Brew-Bruvs" folder is the app's own rule.

In every case, a leaked token reaches only archives it can't decrypt, plus, for Drive, any files the user chose to open with the app.

**Where backups run.**

- **The server** runs scheduled backups to Google Drive, Dropbox and OneDrive, keeping the last N in each.
- **The iPhone app** runs scheduled backups to iCloud Drive, using iOS background tasks. iOS decides when they run, so they are "roughly" on schedule.
- **Manual backup and restore** go through the system file picker on phones (which reaches local storage and every installed cloud app) and through a download and upload on the web.

**Isolation.**

- Backup keys, recovery bundles, acknowledgements, cloud connections and backup runs are visible only to their owning user.
- They are enforced by `can()` and by row-level security (ADR-0011). A brewery role grants nothing.
- Each user has their own data key and key set, so even a mistakenly shared archive or token row is useless to another user.

**Rotation.**

- **New passphrase:** re-encrypts the passphrase bundle only. The key set and the recovery file don't change.
- **New key pair:**
  - New backups use the new identity.
  - The key set grows, and the app issues a new recovery file and bundle, with the acknowledgement again.
- **New master key.** The keyring has more than one user: the per-user data keys here, and saved AI provider keys (ADR-0013). Every secret stored under the keyring records the key id that wraps it.
  - The admin adds the new key at the front of `SERVER_SECRET_KEYS`.
  - On start, the server re-wraps every stored secret, of every kind, onto the new key. It then decrypts each one again to check it.
  - The admin status page shows how many secrets each old key id still wraps. The guide says to remove an old key only when that count is zero.
  - If the admin removes a key that still wraps a secret, the server still starts. Those secrets are marked unreadable, the admin page says which ones, and the affected users are asked to reconnect. A secret is never silently left behind.
- **New per-user data key:** the user's tokens are re-encrypted. They are small, so this is immediate.

**Libraries.**

- [`age-encryption`](https://github.com/FiloSottile/typage) by age's author: BSD-3-Clause, and its `@noble` and `@scure` dependencies are MIT. It runs in Node and in the Expo app.
- Node's built-in `crypto` for AES-GCM.
- A zip library chosen in the implementation PR, under an AGPL-compatible licence.

## Consequences

- **What's protected.** A sealed backup can be read only with the user's recovery file, or with their passphrase bundle and passphrase. Other users, the cloud provider, and anyone holding an archive or a database copy can't read it.
- **What isn't.** The server that builds a backup sees its contents and chooses its key, so backups don't protect data from whoever controls the server while they are made. That is the same trust users already place in the server for their live data. An operator who changes the web app can also capture what's typed into it, so recovery material is safest in the store app or stock `age`. The acknowledgement and the backup screens say both.
- **No lock-in, even after server loss.** Stock `age` and the latest recovery file open every archive, before or after any rotation, on a machine that never saw the server, and give a plain zip.
- **Lost keys are final.** If a user loses both the recovery file and the passphrase bundle (or its passphrase), their backups are lost for good. The acknowledgement makes that explicit, and is asked again after every rotation.
- **What remains.**
  - The admin of the user's own server holds the master keyring, so they could use a token. It reaches only archives they can't read, plus any Drive files the user opened with the app.
  - Admins already hold the user's live data, so this adds no new exposure.
- **Work for admins.**
  - Admins must register OAuth apps with Google, Dropbox and Microsoft to offer those targets. `docs/backups.md` walks through it, and a provider without an app isn't offered.
  - Admins keep `SERVER_SECRET_KEYS` safe and backed up with `.env`. Without it, stored tokens can't be used, and scheduled cloud backups stop until users reconnect.
- **iCloud.** Scheduled iCloud backups depend on the iPhone app being installed and iOS running background tasks. They need the iCloud entitlement in the EAS build.
- **Formats are permanent.** New object types must be added to the archive format and to restore, with a version bump. Old versions must keep restoring.
- **Tests.**
  - Parity tests prove user2 is refused every backup action on user1's data, through the API and straight against the database.
  - Golden archives from each format version must keep restoring.
  - Archives made before and after a rotation open with stock `age`, using only the latest recovery file, and using only the passphrase bundle and its passphrase, on a clean machine with no server.
  - Weak passphrases are refused.
  - A master-key rotation with both a cloud backup connection and a saved AI provider key: both are re-wrapped and checked, the old key's count drops to zero, and removing a key early marks the right secrets unreadable.
  - Provider tests use recorded responses only.
