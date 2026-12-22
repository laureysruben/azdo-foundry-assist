# Azure DevOps + Foundry assistant: plan

The next steps, from 0.4 to 1.0, are in [PLAN-1.0.md](PLAN-1.0.md).

Working name: `azdo-foundry-assist` (pick the product name before any public listing).

## Decisions

| Topic | Decision |
|---|---|
| Audience | Our own team first; a public Marketplace listing is possible later |
| Platform | Azure DevOps Services only. Azure DevOps Server is out of scope |
| AI | Our own Microsoft Foundry resource, through `/openai/v1/` |
| Backend | Azure Functions (TypeScript) in our tenant, using managed identity |
| First features | Backlog help and pull request review |
| Not now | Chat agent, coding agent, prototypes, release management, timesheets, billing |

## Hosting

- **Proof of concept (phase 0):** a Visual Studio credit subscription with the spending limit on,
  made-up work items, no Application Insights, and `gpt-4.1-mini` if it can still be deployed.
- **Team use (phase 1 onward):** a pay-as-you-go or company subscription. The credit is for
  individual development and testing only.

## Architecture

    Extension UI (React) --user's Azure DevOps token--> Azure Function --managed identity--> Foundry
    PR review pipeline task --pipeline's own token--> Azure Function --managed identity--> Foundry

- The extension stores only the backend URL and preferences. No keys: collection-level
  extension data is readable by every user of the extension.
- The Function accepts one configured organization and checks the caller's token by calling
  Azure DevOps. It must reject anonymous identities as well as invalid tokens.
- `getAppToken()` is simpler, but its signing secret is shared by all installations, so it
  would not suit customer-hosted backends later.
- The browser reads and writes work items with the user's own permissions. The backend
  never writes to Azure DevOps.
- The model only proposes changes. A person accepts each field before it is saved.

## Phase 0: prove the risky parts

Goal: a button on a work item sends its title and description to the Function and
streams back a summary from Foundry.

### Needed first (manual)
- [x] Azure DevOps test project, with permission to install extensions
- [x] Marketplace publisher (a private extension still needs one)
- [x] Foundry resource with one model deployment; note its name and region
- [x] Azure subscription access to create a Function App and assign roles
- [x] Command-line tools: `az`, `tfx-cli`, Azure Functions Core Tools

### Build
- [x] npm workspaces: `extension/`, `api/`, `shared/` (request and response schemas), `infra/`
- [x] Extension: one work item form group; read-only work item scope (`vso.work`)
- [x] API: `POST /api/summarize` with schema validation and an input size limit
- [x] Token check, with unit tests for valid, invalid, anonymous and wrong-organization callers
- [x] Foundry client: Responses API, falling back to Chat Completions if unsupported
- [x] Bicep: Function App, managed identity, role assignment on Foundry, allowed origins
- [x] Publish privately and share only with our organization

### Questions the spike must answer
1. Can the Function verify an extension user's token and organization reliably?
2. Which origin does the extension call from, and does CORS work with it?
3. Does streaming work from Foundry through the Function to the extension?
4. Does managed identity work with our chosen model, without any API key?
5. What do tokens, cost and response time look like for a typical work item?

### Findings (first live run, 2026-12-22)

The full chain works: the panel in a work item shows a summary from our own Foundry model.

1. **Caller check: works for members.** The backend accepts a member through the Azure CLI and
   through the extension, and answers 401 without a token. With an invalid token, an organization
   with public projects answers 200 with an anonymous identity, so the backend checks the identity
   and not only the status. Still to test live: a real user from another organization.
2. **CORS: works** with `https://<publisher>.gallerycdn.vsassets.io` as the only allowed origin.
3. **Streaming: held back.** Three requests finished in the same instant as their first data
   arrived. Our own code passes text on immediately, so Azure Functions or the network in between
   collects it. Accepted for now: show a clear progress message for longer answers.
4. **Managed identity: works** with `gpt-4.1-mini`, without an API key.
5. **Usage:** a short work item took 151 input and 44 output tokens. A 2,700 character
   description took about 1 second, or 2.5 seconds for the first request of a series.

Also learned:
- On networks that inspect TLS traffic, the Azure CLI may fail to download Bicep. Installing Bicep
  with `winget` and setting `bicep.use_binary_from_path=true` avoids that.
- A new Marketplace upload cannot be installed until its verification finishes.
- The panel uses plain TypeScript for now. `azure-devops-ui` requires React 16, so decide on
  React and a component library when phase 2 needs real UI.

### Done when
- The summary streams in a real work item in the test project
- Requests with an invalid, anonymous or wrong-organization token are rejected
- No Foundry key exists in the code, extension storage or app settings
- The answers to the five questions are recorded in this file

If question 1 fails, use `getAppToken()` for the team version and revisit before going public.

## Phase 1: team setup
- [x] Settings page: "Test connection", the model per feature, token use and estimated cost
- [x] Model per feature, as Function App settings
- [x] Daily limit per user
- [x] Logs contain metadata only, never work item text or code

Changed from the first plan: the backend URL and models are not editable on the settings page.
Extension storage is not admin-only, so any member could redirect everyone's tokens.

## Phase 2: backlog
- [x] Improve a work item, with a field-by-field comparison. Suggestions go into the form; the user saves
- [x] Acceptance criteria, child items and test cases, created with the user's own permissions
- [x] Gaps: missing dependencies, edge cases and open questions
- [x] Summary split into decisions, open questions and action items
- [x] Needs the work item write scope, which the organization must approve again

Changed from the first plan: replies are no longer streamed. The hosting platform held the text
back anyway, and a complete reply can be checked against a fixed format before it is shown.

## Phase 3: pull request review
- [x] Pipeline task triggered by a build validation policy
- [x] PR summary plus inline comments; re-runs do not duplicate comments
- [x] Review rules in the repository, read from the target branch so a PR cannot change them
- [x] File exclusions and diff size limits
- [x] Advisory: it never blocks a merge
- [ ] Try it on a real pull request. Open question: does the backend accept the build identity's token?

## Phase 4: team pilot
- [x] Evaluation set, run whenever prompts change. Public examples in `eval/examples`; our own work
      items and PRs go in `eval/cases`, which git ignores
- [x] Track suggestions shown, used and edited, on the settings page
- [x] Track review comments marked useful, from how people resolve them
- [ ] Fill `eval/cases` with about ten of our own examples and run the set
- [ ] Two weeks of use by a few colleagues, then decide what to improve

## Only if we go public
One-click deployment, onboarding docs, privacy and support pages, pricing, product name.

## Risks
| Risk | Response |
|---|---|
| Prompt injection from work items or PRs | Treat as untrusted text; no automatic writes; escape output |
| Sensitive code sent to the model | Exclusions; check the deployment's region and data terms |
| Runaway cost | Input limits, per-user limits, budget alert |
| Noisy PR comments | Few, high-confidence comments; measure usefulness |
