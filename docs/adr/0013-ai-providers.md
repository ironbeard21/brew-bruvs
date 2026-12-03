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

Brew-Bruvs is self-hosted, and its users expect their data to stay on their server (hard rule 6, the privacy policy). Sending a recipe or a batch to a cloud provider breaks that unless the admin and the user choose it. Language models also get arithmetic wrong, while the project's rule is that all brew math lives in `packages/brew-math` with golden tests (hard rule 2). Imported recipes and web pages may contain text written to steer a model.

## Decision

**Off by default.**

- AI does nothing until an admin turns on at least one provider.
- While none is on, the AI routes return 404, the app shows no AI controls, and the server makes no AI calls.

**Providers.** Two adapters behind one internal interface:

- **Anthropic** (the Messages API).
- **OpenAI-compatible** (Chat Completions). This covers OpenAI and any local or self-hosted server that speaks that API: Ollama, LM Studio, llama.cpp's server, vLLM.

For each provider, the admin sets the base URL, the model, and the key if one is needed, and can test the connection. Only one provider is active for each feature. Requests to a local provider go to the address the admin entered: the public-address checks used for webhooks don't apply, since a local model is usually on the private network. That is safe only because the URL is admin-only: users can never set or change it.

**Keys.** A key comes from an environment variable or the admin settings. In the database it is encrypted with the server master keyring from ADR-0012. It is never logged, returned by the API, exported or put in a backup.

**What leaves the server.**

- Each feature sends only what it needs.
- The ingredient context is catalog data.
- A recipe or batch is sent only when the user picks it as context for a question.
- An import check sends the source text and the parsed draft.
- Nothing about other users, no shipping addresses, and no secrets are ever sent.
- Context is limited to what the asking user can read (`can()`).
- Before the first request to a cloud provider, the app tells the user which provider gets what. A user can turn AI off for themselves.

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

**Research.** Research uses the provider's own web search when the admin turns it on and the provider supports it, and cites its sources. Otherwise it answers from the model and says so.

**Limits and records.**

- Each user has a daily request limit, and the server has a monthly spending cap for cloud providers. Local providers have no cap.
- `ai_requests` records the user, feature, provider, model, token counts and time, never the prompt or the answer.

**Libraries.** Plain `fetch` against the two documented APIs, with responses validated by zod, which is already a dependency. If an official SDK is used instead, it is named and licence-checked in the implementation PR (both are MIT).

## Consequences

- **Default installs are untouched.** Nothing calls a model and nothing about AI shows. Admins who want AI choose between a cloud provider (better answers, but data leaves the server and it costs money) and a local model (private, free, but needs hardware and gives weaker answers).
- **Tests.** Every AI feature must work with a local OpenAI-compatible provider. Tests use recorded responses and a fake local provider, never a live service.
- **Wrong answers are contained.** Brew math never depends on a model, so a wrong AI answer can mislead in words but can't corrupt a recipe's stats. Users still have to judge AI advice, which is why it's labelled.
- **Prompt injection is contained.** It can at worst produce a bad suggestion that the user sees and can reject. It can't change data.
- **Upkeep.** The admin settings, the consent screen, rate limits and the spending cap are new surfaces to build and test. Adding another provider later means adding an adapter behind the same interface.
- **Privacy policy.** It needs a section on AI: which features send what, to whom, and only once the admin and user turn it on.
