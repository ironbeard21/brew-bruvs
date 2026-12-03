# Per-user cloud backup setup

Release 1.1 work in progress. This guide describes the provider registration for the backup clients.
The backup routes, settings screens, and scheduler must be installed before users can connect a
provider. For a whole-server backup, follow the [install guide](install.md#back-up).

Each Brew-Bruvs server operator registers their own OAuth applications. You can offer any of the
three providers. Users authorize access to their own accounts, and the server sends encrypted
`.zip.age` archives. iCloud Drive uses the iPhone app and needs no server OAuth registration. Keep
your recovery file, or your passphrase bundle and its passphrase, somewhere separate from the server
and the archive. [Backup design](adr/0012-per-user-backups.md)

## Before registering a provider

Set `BASE_URL` to the HTTPS address users open, such as `https://brew.example.org`. Register the
callback addresses below as **Web** application callbacks. The registered address must match the
callback's scheme, hostname, port, and path.

A LAN address such as `http://192.168.1.20:8080` cannot be registered as a callback. For a home
server, use a hostname under a registered domain and serve it over HTTPS, for example with a
reverse proxy and a trusted certificate. The user's browser must be able to reach that address
while connecting the provider. If you keep the server on plain HTTP, use manual backups through
the system file picker.

| Provider     | Redirect URI for `https://brew.example.org`                    |
| ------------ | -------------------------------------------------------------- |
| Google Drive | `https://brew.example.org/api/backups/oauth/google/callback`   |
| Dropbox      | `https://brew.example.org/api/backups/oauth/dropbox/callback`  |
| OneDrive     | `https://brew.example.org/api/backups/oauth/onedrive/callback` |

Keep client secrets in the root `.env` or the deployment's secret store. Set both the ID and secret
for a provider. Keep the registrations separate from OIDC sign-in. When the server integration is
installed, restart it after changing its environment.

## Google Drive

1. Create or select a project in the [Google Cloud console](https://console.cloud.google.com/)
   and enable the **Google Drive API**.
2. Configure the Google Auth Platform branding and audience. Use an audience that covers your
   users and add test users while validating the registration.
3. Under **Clients**, create an OAuth client of type **Web application**. In **Authorized redirect
   URIs**, register the Google Drive callback above.
4. Use the `https://www.googleapis.com/auth/drive.file` scope. It grants access to files the app
   creates or the user opens or shares with it. Brew-Bruvs puts backup files in a dedicated folder.
5. Set `BACKUP_GOOGLE_CLIENT_ID` and `BACKUP_GOOGLE_CLIENT_SECRET`.

For unattended backups, check your app's publishing status. Google expires Drive refresh tokens for
external apps in **Testing** after seven days. See [Google's web-server OAuth guide](https://developers.google.com/identity/protocols/oauth2/web-server)
and [refresh-token expiration rules](https://developers.google.com/identity/protocols/oauth2#expiration).

## Dropbox

1. In the [Dropbox App Console](https://www.dropbox.com/developers/apps), create a scoped API app
   with **App folder** access.
2. Under **Permissions**, enable `files.content.write` and save.
3. Under **Settings**, add the Dropbox callback above to **OAuth 2 → Redirect URIs**.
4. Set `BACKUP_DROPBOX_CLIENT_ID` to the app key and `BACKUP_DROPBOX_CLIENT_SECRET` to the app secret.

Brew-Bruvs requests offline access so scheduled jobs can refresh the connection. Dropbox enforces
access to the app folder. [Dropbox OAuth guide](https://docs.dropboxapi.com/dropbox-api/docs/oauth)

## OneDrive

1. In the [Microsoft Entra admin center](https://entra.microsoft.com/), register a new application.
   For this integration, choose **Personal Microsoft accounts only**.
2. Under **Authentication**, add a **Web** platform and register the OneDrive callback above.
3. Under **API permissions**, add the Microsoft Graph **delegated** permission
   `Files.ReadWrite.AppFolder`. The authorization request also asks for `offline_access`.
4. Under **Certificates & secrets**, create a client secret. Use its **Value** in
   `BACKUP_ONEDRIVE_CLIENT_SECRET` and the **Application (client) ID** in
   `BACKUP_ONEDRIVE_CLIENT_ID`.

Use a personal OneDrive account for this connection. To withdraw Microsoft's grant, remove the app
in your [Microsoft account permissions](https://account.live.com/consent/Manage) after disconnecting
in Brew-Bruvs. [App registration](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)
· [OneDrive app folder](https://learn.microsoft.com/en-us/graph/onedrive-sharepoint-appfolder)

## Server credential keyring

Set `SERVER_SECRET_KEYS` to a comma-separated list of key IDs and base64-encoded 32-byte keys.
Generate each key with `openssl rand -base64 32`. Protect the keyring and keep a protected copy
with your deployment recovery material. This keyring protects stored cloud connections and AI
provider credentials. Users' archive recovery material is separate.

For a rotation after the server integration is installed:

1. Generate a new key and prepend it using a new key ID. The format is
   `v2:<new-key>,v1:<old-key>`.
2. Restart the server. It rewraps and verifies every stored secret under the new key.
3. Check that the admin status page shows zero secrets under the old key before removing it.
4. Update the protected copy and restart with the pruned keyring.

If a key used by a stored connection is lost, the affected connection needs to be authorized again.
