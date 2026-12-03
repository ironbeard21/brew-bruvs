# Release 1.1: Brewer's toolkit

Release 1.1 is the next release after 1.0. It comes before Phase 3 (linking servers). It adds six things the maintainer asked for in #106:

- notes on everything
- weight ↔ volume conversion
- the secondary fermentation calculators
- bottle labels
- per-user encrypted backups to the user's own disk or cloud
- AI help from cloud or local models, off by default

Everything here ships together in 1.1.

Release 1.1 starts once 1.0 is tagged (P2-17).

**Exit gate:** on a clean machine, start the release image → add notes to a recipe, a batch, an inventory item, a piece of equipment, an equipment profile, and to yourself and a brewery; each note keeps its own visibility, and a private note on a public recipe stays private → enter 2 cups of honey and 1 lb of corn sugar and see the weight and volume in each other's units; crushed malt, which has no open density yet, offers no volume units and says why → run every secondary calculator for beer, then mead, wine and cider, and check the results against the golden tests → design a bottle label for a beer and a mead batch, its stats filled in from the batch, and export it as PDF and PNG → user1 sets a backup passphrase, saves the recovery file and passphrase bundle, ticks the acknowledgement, and backs up to disk; restore it into a fresh account → user1 rotates their backup key, saves the new recovery file, and backs up again; with the source server shut down, stock `age` and the new recovery file open both the pre- and post-rotation archives on another machine, and so do the passphrase bundle and its passphrase → user1 connects Google Drive, Dropbox and OneDrive (from the admin guide's app registrations) and a scheduled backup lands in each; on an iPhone, a backup lands in iCloud Drive → user2 on the same server can't list, run, download or restore any of user1's backups, nor use their connections, through the API or straight against the database → with AI off (the default), no AI controls show and nothing calls a provider; an admin turns on a cloud and a local (OpenAI-compatible) provider, and AI checks an imported recipe's parse results and answers an ingredient question → upgrade a 1.0 server and nothing is lost → iOS and Android builds pass TestFlight and Play internal testing → CI is green on `main`, including the end-to-end job.

## Order of work

Two ADRs come first, because the backup and AI code depends on them. The schema (R11-01) lands next. Then the lanes run in parallel. Arrows are "must merge first".

```
R11-02 ADR: backups ──┐
R11-03 ADR: AI ───────┤
                      └─ R11-01 schema v4 ─┬─ R11-04 notes everywhere ─────────── R11-14 notes (app)
                                           ├─ R11-05 weight ↔ volume (brew-math) ┬ R11-15 units + calculators (app)
#108 density research ─────────────────────┼─ R11-06 catalog densities ──────────┘
                                           ├─ R11-07 secondary calcs: beer ─── R11-08 mead, wine, cider ── R11-15
                                           ├─ R11-09 labels + uploads ─────────── R11-16 label designer (app)
                                           ├─ R11-10 backups: archive + restore ┬ R11-17 backups (app)
                                           │  └─ R11-11 cloud targets ──────────┘
                                           └─ R11-12 AI providers ── R11-13 AI features ── R11-18 AI (app)
R11-19 end-to-end journeys (as screens land)
R11-20 gate check + 1.1 (maintainer)
```

R11-05 and R11-07 only touch `packages/brew-math` and can start before the schema.

| Lane       | Agent       | Tasks                                                     |
| ---------- | ----------- | --------------------------------------------------------- |
| Core       | Claude      | R11-01 to R11-05, R11-07 to R11-10, R11-12, R11-13 (part) |
| Platform   | Codex       | R11-06, R11-11, R11-13 (import checks), R11-19            |
| App        | Antigravity | R11-14 to R11-18                                          |
| Maintainer | You         | ADR approval, R11-20, all merges                          |

Reviews follow AGENTS.md: Codex reviews Core, Claude reviews Platform and App, and Antigravity reviews the end-to-end tests.

## Tasks

Each becomes one GitHub issue using the Task template. Every task ends with `pnpm lint && pnpm typecheck && pnpm test` passing, and merges through a PR with the required checks green.

### R11-01 Database schema v4

Lead Claude · Review Codex · Depends: R11-02, R11-03 · Contract change

- [ ] Notes can also be about an inventory item, equipment item or equipment profile (today: a recipe, a batch, or nothing). At most one subject, as now
- [ ] Catalog ingredient rows gain `density_kg_per_l`, with its own `sources` and `licenses`
- [ ] `labels`: owner, batch or recipe, beverage, template, size, fields, image ids; shareable like other objects
- [ ] `uploads`: owner, content type, size, checksum, storage key
- [ ] Backups:
  - `backup_keys`: user, public key, key id, created and retired at; the user's passphrase bundle (optional)
  - `backup_acknowledgements`: user, text version, at
  - `cloud_connections`: user, provider, encrypted token, data-key id, last used
  - `backup_runs`: user, target, state, size, at
- [ ] AI: `ai_providers` (server settings, admin only) and `ai_requests` (user, feature, provider, tokens, at; no prompt text)
- [ ] Row-level security policies for every new table: owner-only for backups and cloud connections, whatever role
- [ ] The migration applies, and its down file rolls back cleanly

### R11-02 ADR-0012: per-user backups

Lead Claude · Review Codex · Approve: maintainer

- [ ] Format: an ordinary zip (a `manifest.json` with the format version, JSON per object type, recipes as BeerJSON, label images), encrypted with age as `.zip.age`
- [ ] Encryption:
  - an age X25519 identity per user, made on their device; rotation adds a new one, and the user's key set is all of them
  - plaintext boundary: the server holds the public keys and, unless the user declines, the passphrase bundle (the key set encrypted with the passphrase). It never holds a private key in plaintext, the passphrase, or the recovery file
  - recovery material: the recovery file (every identity, plain) or the passphrase bundle, re-issued after every rotation; either opens every archive with stock `age`, with no server
  - who it protects against: sealed archives and recovery material are safe from other users, cloud providers and database copies. Scheduled server-side backups are built by the server, so their contents rely on trusting its operator, as live data already does
- [ ] Cloud tokens: AES-256-GCM under a per-user data key, which is wrapped by a server master keyring from environment variables (`SERVER_SECRET_KEYS=v2:…,v1:…`, shared with AI keys)
- [ ] Rotation:
  - changing the passphrase re-encrypts the bundle; the key set is unchanged
  - a new key pair grows the key set, and the recovery file and bundle are re-issued, with the acknowledgement again
  - a new master key: every secret under the keyring (cloud tokens and AI keys) is re-wrapped and verified before the admin removes the old key
- [ ] Isolation: only the owner can list, run, change, download or restore their backups and connections. A brewery role grants nothing here
- [ ] The acknowledgement, naming the recovery file and passphrase bundle, asked before the first backup and after every rotation; losing both means losing the backups
- [ ] Libraries and licences: `age-encryption` (BSD-3-Clause) and Node `crypto`

### R11-03 ADR-0013: AI providers

Lead Claude · Review Codex · Approve: maintainer

- [ ] Off by default. An admin turns it on per provider. No AI controls show while it is off
- [ ] Providers:
  - Anthropic and OpenAI (cloud)
  - any OpenAI-compatible endpoint, which covers local Ollama, LM Studio, llama.cpp and vLLM
- [ ] Keys: from environment variables or admin settings (stored encrypted, like cloud tokens). Never logged or returned
- [ ] What leaves the server:
  - the user sees which provider gets what before sending
  - cloud providers get only what a feature needs
  - nothing about other users goes, and never a shipping address
- [ ] AI never does brew math: numbers come from `packages/brew-math`, and AI output is advice or a suggested draft the user accepts
- [ ] Rate limits per user and a per-server spending cap

### R11-04 Notes everywhere

Lead Claude · Review Codex · Depends: R11-01

- [ ] Create, edit and list notes about any shareable object, about yourself, or about a brewery you belong to
- [ ] A note keeps its own owner, visibility and shares, as now. Being able to read an object does not let you read its notes: a private note on a public recipe stays private
- [ ] "Visible to whoever can read the subject" is an explicit choice when writing a note, never the default, and never applied to existing notes
- [ ] Upgrade regression: private and shared notes on recipes and batches created before 1.1 keep exactly their readers after the migration
- [ ] Each route: success, permission-denied and validation-error tests, with one case per brewery role

### R11-05 Weight ↔ volume conversion

Lead Claude · Review Codex · Depends: #108

- [ ] `brew-math` converts between mass and volume for an ingredient with a density: g, kg, oz, lb ↔ mL, L, tsp, tbsp, US cup, US fl oz, US gal
- [ ] It returns an error result when the ingredient has no density; it never guesses
- [ ] Golden tests from the research document's values

### R11-06 Catalog densities

Lead Codex · Review Claude · Depends: R11-01, #108

- [ ] Densities from #108's open-licensed values, loaded in order: beer, mead, wine, cider
- [ ] Each value keeps its source and licence; ingredients with no open value stay without one
- [ ] The importer's counts are checked like the existing catalog

### R11-07 Secondary fermentation calculators: beer

Lead Claude · Review Codex · Depends: none

- [ ] Research each formula from open sources, cited in the code and the tests
- [ ] Dry-hop rate (g/L ↔ oz/gal, by target intensity)
- [ ] Fruit additions: sugar contributed, the gravity and ABV change
- [ ] Back-sweetening with fermentable and unfermentable sugars (lactose, maltodextrin) to a target gravity
- [ ] Oak (chips, cubes, spirals) by volume and contact time
- [ ] Finings (gelatin, Biofine, Irish moss) by volume
- [ ] The ABV after a secondary addition that ferments
- [ ] Reuse what exists (`sugarToRaiseGravity`, `potassiumSorbate`, `potassiumMetabisulfite`, `blend`) instead of re-implementing it
- [ ] Golden tests for each, generated by `test/golden/generate.py`

### R11-08 Secondary fermentation calculators: mead, wine, cider

Lead Claude · Review Codex · Depends: R11-07

- [ ] Back-sweetening with honey, juice or concentrate to a target gravity
- [ ] Fruit additions to mead and wine
- [ ] Step feeding to a target ABV
- [ ] Fining agents (bentonite, chitosan and Kieselsol, Sparkolloid)
- [ ] Oak by volume and contact time
- [ ] Golden tests for each

### R11-09 Labels and image uploads

Lead Claude · Review Codex · Depends: R11-01

- [ ] Uploads: images only (PNG, JPEG, WebP), checked by content not extension, a size limit, and metadata stripped. Stored in a new Docker Compose volume. The install guide's backup and restore steps cover that volume as well as the database
- [ ] Labels:
  - create, edit, delete and list, for every beverage
  - fields filled from the batch's stats through `brew-math`, with any field the user can override
  - an imported recipe's credit carries onto its labels and can't be removed
- [ ] Sharing like other objects; each route has success, permission-denied and validation-error tests

### R11-10 Backups: archive and restore

Lead Claude · Review Codex · Depends: R11-01, R11-02

- [ ] Set up:
  - the user's device creates the identity; the server receives only the public key and, unless declined, the passphrase bundle
  - the passphrase is set and checked for strength
  - the recovery file and passphrase bundle are issued, and the acknowledgement is recorded before the first backup and after every key rotation (wording in ADR-0012)
- [ ] Export: everything the user owns, plus brewery data where they are an Owner. Never passwords, sessions, device or webhook secrets, cloud tokens or shipping addresses
- [ ] Restore:
  - into the same or another server, into a new or existing account
  - ids remapped, nothing overwritten, credit kept
  - older format versions still restore
- [ ] Parity tests: user2 is refused every backup action on user1's data, through the API and straight against the database
- [ ] Recovery tests: archives made before and after a rotation open with stock `age` on a clean machine with no server, using only the latest recovery file, and using only the passphrase bundle and its passphrase

### R11-11 Cloud backup targets

Lead Codex · Review Claude · Depends: R11-10

- [ ] Google Drive (`drive.file`), Dropbox (App folder) and OneDrive (`Files.ReadWrite.AppFolder`), using each admin's own OAuth app registrations from environment variables. A provider without one isn't offered
- [ ] Scheduled backups per user, keeping the last N in each target; manual "back up now"
- [ ] Tokens encrypted as in ADR-0012, refreshed through OAuth, revoked at the provider on disconnect, never logged
- [ ] An admin guide, `docs/backups.md`: registering each provider's app, the redirect URLs, scopes, environment variables (added to `.env.example`), and rotating the master key
- [ ] Tests use recorded provider responses, never the live services

### R11-12 AI providers

Lead Claude · Review Codex · Depends: R11-01, R11-03

- [ ] One interface for Anthropic, OpenAI and OpenAI-compatible endpoints; admin settings to turn each on, set the model, and test the connection
- [ ] Off by default; with every provider off, AI routes return 404 and the app hides AI
- [ ] Rate limits, the spending cap, and `ai_requests` accounting
- [ ] Tests use recorded responses and a local fake provider

### R11-13 AI features

Lead Claude, with Codex for import checks · Review each other · Depends: R11-12

- [ ] Ingredient help: what an ingredient is or does, and substitutions, using catalog data
- [ ] Check parse results: after a BeerXML, BeerJSON, URL or Brewfather import, AI points out likely mistakes in the draft for the user to fix (Codex)
- [ ] Answer brewing questions, with the user's recipe or batch as context only when they choose it
- [ ] Research: a sourced summary the user can save as a note
- [ ] Every answer that involves numbers gets them from `brew-math`

### R11-14 Notes everywhere (app)

Lead Antigravity · Review Claude · Depends: R11-04

- [ ] A notes panel on every detail screen, plus "My notes" and a brewery's notes
- [ ] Controls hide what your role can't do; the server still refuses it

### R11-15 Units and calculators (app)

Lead Antigravity · Review Claude · Depends: R11-05, R11-06, R11-07, R11-08

- [ ] Volume units (cups, tbsp, tsp, fl oz) for ingredients with a density, in the user's preferred units
- [ ] Screens for every secondary calculator, grouped by beverage; they work offline like the others

### R11-16 Label designer (app)

Lead Antigravity · Review Claude · Depends: R11-09

- [ ] Templates and sizes (12 oz / 330 mL bottle, 16 oz can, 22 oz bomber, 750 mL wine bottle), for every beverage
- [ ] Stats filled in from the batch; image upload; text and colour; a live preview in the current theme or the label's own colours
- [ ] Print-ready PDF and PNG export

### R11-17 Backups (app)

Lead Antigravity · Review Claude · Depends: R11-10, R11-11

- [ ] Set up a backup:
  - passphrase, with the strength check
  - the recovery file and passphrase bundle, to save, print or export, and the choice not to keep the bundle on the server
  - the acknowledgement checkbox; backups can't start until it's ticked
- [ ] Rotate the backup key: export the new recovery file and bundle, and tick the acknowledgement again
- [ ] The web app's backup and restore screens say that the strongest protection needs the store app or stock `age`
- [ ] Back up and restore through the system file picker: disk, Files, iCloud Drive, Google Drive, Dropbox, OneDrive. On the web, a download and an upload
- [ ] Connect and disconnect Google Drive, Dropbox and OneDrive; see scheduled runs and failures
- [ ] iCloud Drive scheduled backups from the iPhone app (iOS background tasks; "roughly daily"), with the iCloud entitlement in the EAS build profile

### R11-18 AI (app)

Lead Antigravity · Review Claude · Depends: R11-13

- [ ] Admin: turn providers on, set keys and models, and test them
- [ ] Ingredient help, import checks, questions and research where each fits. Before sending, the app shows which provider will receive what
- [ ] Nothing about AI shows while it is off

### R11-19 End-to-end journeys

Lead Codex · Review Antigravity · Depends: screens as they land

- [ ] Playwright: notes on every object; a label designed and exported; a backup to disk and its restore; user2 denied user1's backups; AI off by default, then a fake provider turned on
- [ ] A 1.0 → 1.1 upgrade job, like P2-10's

### R11-20 Gate check and 1.1 (maintainer)

Owner: you · Depends: everything above

- [ ] Approve ADR-0012 and ADR-0013
- [ ] Open issues R11-01 to R11-19 from this file
- [ ] Run the exit gate; submit the app updates to the stores; tag `1.1.0`

## Decisions

Decided by the maintainer between 2026-12-01 and 2026-12-03, in #106.

1. **Scope:** everything here ships in 1.1, the next release after 1.0, before Phase 3.
2. **Notes** go on every level: users, breweries, and every object.
3. **Weight ↔ volume** follows the order beer, mead, wine, cider, and uses only open-licensed densities (#107, #108).
4. **Secondary calculators:** all of them ship in 1.1. Beer comes first, then mead, wine and cider.
5. **Labels:** printable bottle and can labels, for every beverage.
6. **Backups:**
   - Users back up to their own disk or to Google Drive, iCloud Drive, Dropbox or OneDrive, and can restore from any backup. Both manual and scheduled backups are in.
   - The user's server may hold their cloud tokens, encrypted so other users can't reach them.
   - Each admin registers their own OAuth apps, following a guide.
   - Users must acknowledge that losing both the recovery file and the passphrase bundle (or its passphrase) means losing their backups.
   - Claude picks the encryption library and the key rotation (ADR-0012).
7. **AI:**
   - cloud and local models, off by default
   - first uses: ingredient help, checking parse results, answering questions, research

## After 1.1

Phase 3 links servers over ActivityPub (ADR-0007), as described in `phase-2.md`. Then Phase 4 is the swap marketplace.
