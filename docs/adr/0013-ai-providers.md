# 0013. Optional AI from cloud or local models, off by default

- Status: Proposed
- Date: 2026-12-03

## Context

Release 1.1 adds AI help (#106). The first uses are:

- explaining ingredients and suggesting substitutions
- checking the results of a recipe import for parsing mistakes
- answering brewing questions
- research

The maintainer wants both cloud models and local ones, and wants AI off by default.

Brew-Bruvs is self-hosted, and its users expect their data to stay on their server (hard rule 6, the privacy policy). Sending a recipe or a batch to a cloud provider breaks that unless the admin and the user choose it. Two more problems:

- **Arithmetic.** Language models get arithmetic wrong, while the project's rule is that all brew math lives in `packages/brew-math` with golden tests (hard rule 2).
- **Untrusted text.** Imported recipes and web pages may contain text written to steer a model, and personal details about other people.

## Decision

**Off by default.**

- AI does nothing until an admin turns on at least one provider.
- While none is on, the AI routes return 404, the app shows no AI controls, and the server makes no AI calls.

**Providers.** Two adapters behind one internal interface:

- **Anthropic** (the Messages API).
- **OpenAI-compatible** (Chat Completions). This covers OpenAI and any local or self-hosted server that speaks that API: Ollama, LM Studio, llama.cpp's server, vLLM.

For each provider, the admin sets:

- the base URL, the model, and the key if one is needed
- whether it is **cloud** or **local**
- whether provider-side web search is allowed
- for cloud models, the prices described under "Spending cap"

The admin can test the connection. Only one provider is active for each feature.

Requests to a local provider go to the address the admin entered: the public-address checks used for webhooks don't apply, since a local model is usually on the private network. That is safe only because the URL is admin-only: users can never set or change it. Every provider call has a timeout and doesn't follow redirects.

**Keys.**

- A key comes from an environment variable or the admin settings.
- In the database it is encrypted with the server keyring `SERVER_SECRET_KEYS` from ADR-0012.
- If that keyring isn't set, saving a key in the admin settings is refused, and keys from environment variables still work.
- A key is never logged, returned by the API, exported or put in a backup.

**Consent, checked by the server.**

- Before a user's first request to a provider, they must positively agree to send to that provider, by name, the categories of data each feature sends. The server records the consent: user, provider id, cloud or local, data categories, web search on or off, and consent version.
- Every AI request checks it at the API. Missing, revoked or outdated consent returns `403 consent_required`, with what needs agreeing to.
- Consent goes out of date when the provider or its URL changes, when it switches between local and cloud, when a feature's data categories change, or when web search is turned on.
- A user can revoke consent, or turn AI off for themselves, at any time.

**What leaves the server.** Each feature builds its request from an allowlist of fields, never from whole objects or raw files:

- **Ingredient help:** catalog fields (name, type, origin, characteristics) and the user's question.
- **Questions with context:** a recipe or batch's brewing fields, reduced to typed values (see below), when the user picks it. Recipe names, notes, step instructions, author names, owner and share lists, and locations are left out.
- **Import checks:**
  - For BeerXML, BeerJSON and Brewfather imports, the source and the parsed draft are both reduced to typed values, and both are sent. The raw file is not.
  - For URL imports, only the ingredient lines the importer extracted are sent, each one reduced to typed values plus its short ingredient text, and only if it passes the free-text rule. Page prose, step instructions and comments are not.
  - Anything that can't be reduced like this isn't sent to a cloud provider. A local provider may check it.
- **Research:** the user's question, and a recipe or batch only as above.

**Typed values, and the free-text rule.** Allowed fields can still hold arbitrary text, so a field being on the allowlist isn't enough by itself.

- **Typed values are sent as values:**
  - numbers with units (amounts, times, temperatures, gravities, alpha acid, colour)
  - enums (ingredient type, step type, use, beverage, style code)
  - catalog ids with their catalog names
- **Free text is allowed in only one place: an ingredient's name when it doesn't match the catalog.** Even then it must pass all of these:
  - at most 80 characters
  - it has no email addresses, phone numbers, links, street-address patterns, or strings that look like keys or tokens (long runs of letters and digits)
- **If a field fails the rule,** that field, or for an import check that line, isn't sent to a cloud provider. The user is told which part was held back and why. A local provider may still check it.
- **Long free text is never sent to a cloud provider as context or import data:** step instructions, recipe names, descriptions, notes.
- **The user's own question** is sent as they wrote it: they wrote it and chose to send it. Before sending to a cloud provider, the app warns if the question looks like it contains an email address, phone number, street address or key, and lets the user edit it.

The context a user may pick for a cloud request is narrower than what they can read:

- **Allowed:** objects they own, and objects owned by a brewery whose Owner has allowed cloud AI for the brewery's data.
- **Left out:** an object shared with them by another user, until that owner allows cloud AI on it.
- **Local providers:** follow `can()` as usual.

Never sent, to any provider: other users' accounts or email addresses, shipping addresses, locations, secrets, tokens, or objects the user can't read.

**Numbers come from brew-math.**

- AI output is advice and suggested drafts.
- Any number the app shows as a result (gravity, ABV, IBU, a dose) is computed by `packages/brew-math`.
- Where a feature needs numbers, the model is given brew-math functions as tools, and their results are what the user sees.
- AI text is always labelled as AI.

**AI never acts on its own.**

- AI has no tools that write data.
- An import check returns a list of suspected problems (field, issue, suggested value), checked against a schema. The user accepts or ignores each one.
- Research results are saved as a note only when the user chooses to.
- Imported text and web content are passed to the model as data, never as instructions.

**Research.** Research uses the provider's own web search only when all of these hold: the admin allows it, the provider supports it, the user's consent covers it, and the spending cap below can bound its cost. It cites its sources, and the number of searches in each request is capped. Otherwise it answers from the model and says so.

**Spending cap.**

- For each cloud model, the admin enters prices: per million input tokens, per million output tokens, and per web search.
- A cloud model without prices can't be turned on.
- The server has a monthly budget, and each user a daily request limit. Local providers have neither.
- Before sending a request, the server reserves its worst-case cost in a database transaction that locks the month's budget row. If the reservation would pass the budget, the request is refused. This makes the cap hold under concurrent requests.
- The worst case covers the full request:
  - the prompt's input tokens
  - the request's `max_tokens` of output
  - the search cap times the per-search fee
  - every input token the provider adds itself, such as search results it reads back into the model (Anthropic, for one, bills those as input tokens)
- Each adapter must state a hard upper bound for that provider-added input, from a limit the provider enforces on the request, before the feature can use it. The prompt size and `max_tokens` alone don't bound it.
- If a provider offers no enforceable limit on what its tools add, provider-side search is unavailable on that provider. Research then answers from the model and says so.
- After the response, the reservation is replaced by the actual cost from the provider's usage report, including searches and tool-generated input.
- A feature or model whose cost can't be bounded this way (no output limit, unlimited tools, unbounded tool input) isn't available on cloud providers.

**Records.** `ai_requests` records the user, feature, provider, model, token and search counts, reserved and actual cost, and time. It never records the prompt or the answer.

**Libraries.** Plain `fetch` against the two documented APIs, with responses validated by zod, which is already a dependency. If an official SDK is used instead, it is named and licence-checked in the implementation PR (both are MIT).

## Consequences

- **Default installs are untouched.** Nothing calls a model and nothing about AI shows. Admins who want AI choose between:
  - a cloud provider: better answers, but data leaves the server and it costs money
  - a local model: private and free, but needs hardware and gives weaker answers
- **The privacy promise is checked, not just stated.** A cloud request without current consent, or with a field outside a feature's allowlist, fails at the API, and tests prove it.
  - The cost is a consent screen per provider, re-consent when things change, and an allowlist to maintain for each feature.
  - Brewery owners get a setting, and object owners a per-object switch, for cloud AI on shared data.
- **The cap is a real limit.** Admins must enter and maintain prices for cloud models. A wrong price makes the cap wrong, so the admin screen shows the prices next to the provider's pricing page link.
- **Tests.**
  - A fixture puts disallowed text (an email address, a street address, a key-like string) inside allowed fields: an unmatched ingredient name, a step's instructions, a URL-import line. None of it reaches a cloud provider, and the user sees what was held back.
  - A recorded search response whose provider-added input is larger than the original prompt: the reservation covered it, or search was unavailable for that provider. The month's budget is never exceeded.
  - Every AI feature must work with a local OpenAI-compatible provider.
  - Tests use recorded responses and a fake local provider, never a live service.
  - Tests cover missing, revoked and outdated consent, allowlisted payloads (no field outside the allowlist ever sent), shared objects being left out, and the cap holding under concurrent requests.
- **Wrong answers are contained.** Brew math never depends on a model, so a wrong AI answer can mislead in words but can't corrupt a recipe's stats. Users still have to judge AI advice, which is why it's labelled.
- **Prompt injection is contained.** It can at worst produce a bad suggestion that the user sees and can reject. It can't change data.
- **Upkeep.** The admin settings, the consent records, the allowlists, rate limits and the spending cap are new surfaces to build and test. Adding another provider later means adding an adapter behind the same interface.
- **Privacy policy.** It needs a section on AI: which features send what, to whom, and only after the admin turns a provider on and the user consents.
