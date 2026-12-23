# Plan: from 0.4 to 1.0

1.0 means: an administrator can set everything up from the settings page, decide who uses what
and where, and the answers are good because the model knows the product and the code.
Phases 0 to 4 are in [PLAN.md](PLAN.md).

Markers: **[docs]** documented by Microsoft, **[seen]** used by other published extensions,
**[test]** an assumption that the spikes below must confirm first.

## Main choices

| Topic | Choice | Why |
|---|---|---|
| Where reviews run | In a pipeline, in every case | The agent has the whole repository on disk, and access follows pipeline permissions. No extra identity that can read everything |
| "Review this" button | Starts that same pipeline for one pull request | One way of reviewing, so one thing to test and secure |
| Finding context in code | The model searches and reads files itself, with `git grep` and `git show` | Always up to date and exact, and no index to host. Add an index only if measurements show it is needed |
| Finding context for work items | A short product profile, plus lookups with the user's own permissions | People never see text from work items or code they cannot open themselves |
| Other repositories | Only the ones an administrator links | A review comment can quote what the model read, and everyone on the pull request can see it |
| Settings | Stored in the backend; only administrators can change them | Extension storage can be changed by every user |

**Alternative considered: the backend reviews by itself**, started by a service hook. It needs no
pipeline or file in each repository. But it needs its own Azure DevOps identity that can read all
those repositories and a license for that identity. It is possible for us, because our organization is
connected to the same Entra tenant as the backend **[docs]**. Reconsider it if pipeline waiting time or
minutes become a problem. The review code will not depend on the pipeline, so moving it later stays possible.

## Order

| Version | Content | Depends on |
|---|---|---|
| Spikes | Seven short tests in the real organization | |
| 0.5 | Settings, access per user or group, on/off per project | Spikes 1 to 3 |
| 0.6 | Reviews that know the whole repository | Spike 4 |
| 0.7 | Automatic review setup, auto review in branch policies, "Review this" button | 0.5, 0.6, spikes 4 to 6 |
| 0.8 | Work item help that knows the product | 0.5, spike 7 |
| 0.9 | Reviews that also know linked repositories | 0.6, 0.7 |
| 1.0 | Hardening and pilot | All |

Repository context comes before automatic setup on purpose. It changes the pipeline file, so setting up
many repositories first would mean updating all of them again. It also avoids rolling out weak reviews.

## Spikes

Start with the review task of 0.4.0 on one real pull request, which has not been tried yet. It answers the first half
of spike 4, and 0.6 and 0.7 build on it.

1. **Group membership.** Can the backend read the caller's groups with their token (`vso.identity`),
   including nested and Entra groups? Can it recognize organization and project administrators?
2. **Backend URL.** Can only project administrators write a project property, while members can read it?
3. **Hiding features.** Does a per-project feature switch hide the work item panel, not only tabs and menus?
4. **Pipeline token.** Does the backend accept the build identity, and can it tell which project it is from?
   Can the task fetch `refs/pull/<id>/merge` and the base commit with the job token?
5. **Setup calls.** Create a pipeline and a build policy through REST with an administrator's token.
   Which part fails without rights, and how clear is the error?
6. **Button.** Start the pipeline from the pull request menu with the pull request number as a parameter.
7. **Product lookups.** Do the search services accept the extension user's token from the backend?

## 0.5 Settings and access

**Status:** built, except these parts:
- *Backend URL* and *Azure DevOps' own feature switches* wait for spikes 2 and 3 in the real organization.
  Until then the URL stays in the package, and a project that is off shows a panel with a short message.
- *Repository switch*: moved to 0.7, where the setup per repository is built.
- `vso.project_write` is therefore not requested yet. `vso.project` (read) is, for the list of projects.

**Settings page (organization administrators)**
- Turn each feature on or off: summary, improve, acceptance criteria, child items, test cases, gaps, review.
- Set each feature to *everyone* or to *selected users and groups*.
- Turn projects on or off, with a default for new projects.
- Choose the model per feature from a list that is fixed in the Azure settings, and change the daily limits.
- Show who changed what and when.

**Project settings page (project administrators):** the same switches for their own project. They can
restrict what the organization allows, never widen it.

**Order of rules:** organization switch, then project switch, then repository switch (reviews only),
then user or group. All must allow it. A missing answer from Azure DevOps means no.

**How it works**
- New table `assistsettings` with versioned documents, so two administrators cannot overwrite each other.
- `GET /api/access?project=` returns what this user may use here. The panel shows only that.
- Every request sends its project, and the backend applies the same rules again. Hiding a button is not
  a security measure. Group results are remembered for five minutes.
- Pipelines are checked on project and repository instead of on user.
- Per-project visibility also uses Azure DevOps' own feature switches (`ms.vss-web.feature` with
  `hostScopes: ["project", null]`) **[seen]**, so tabs and menu items disappear completely. The settings
  page writes them; the backend's settings stay the truth.

**Backend URL.** Until now it is fixed in the package, because whoever controls the URL receives users'
Azure DevOps tokens. To make it editable without that risk:
- Store it as a project property, which should need the "Manage project properties" permission
  (spike 2). The organization page writes it to all enabled projects at once.
- Only accept `https` addresses, and show the address and a warning before saving.
- Save only after the new backend passes the connection test.
- The review task takes the address from its pipeline file, written by the setup in 0.7.
- If spike 2 fails, keep the URL in the package. An address that any member can change is not acceptable.

**Done when** a user outside the group sees no buttons and gets a 403 when calling the backend directly,
and a project that is off refuses both the panel and the pipeline.

## 0.6 Reviews that know the repository

**Status:** built. Different from this plan:
- The model asks for lookups in its normal structured answer, so every model that supports structured outputs works.
- No lookup for the history of a file: the pipeline checks out only the last commit, to stay fast.
- After a push, whole files that changed since the last review are reviewed again, not only the new lines.
- The comparison on ten of our own pull requests still has to be done, with `npm run review-local`.

Today the model gets only the changed lines. It cannot see who calls a changed function, whether a
helper already exists, or what the project's conventions are.

**Steps of a review**
1. **Collect.** The diff, the pull request text, linked work items with acceptance criteria, conventions
   (`AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`, README and the review rules, from the target branch), and
   a map of the folders.
2. **Investigate.** The model asks for what it needs: list files, search, read part of a file, history of
   a file. For example: find all callers of a changed function, read its tests, compare with similar code.
3. **Verify.** A second pass tries to disprove each finding. Findings without evidence are dropped.
4. **Comment.** Each comment names the files that prove it, for example "still called with two arguments
   in `src/orders.ts:42`". The summary says which acceptance criteria the change does and does not cover.

**How it works**
- The task runs the tools on the build agent. The backend stays the only one that calls the model.
  A new endpoint `POST /api/review/step` handles one model turn, so no request comes near the 230 second
  limit for HTTP functions **[docs]**. The task keeps the conversation; the backend stores no code.
- Tools read from Git commits, never from files on disk. That rules out links pointing outside the
  repository. No code from the repository is ever run.
- Exclusions also apply to searches and file reads, so secret files stay out.
- Limits per review: number of steps, tokens and minutes, counted by the backend. When one is
  reached, the model finishes with what it has, and the summary says so.
- The pipeline changes from `checkout: none` to a checkout of the repository.
- Later commits are reviewed for what changed since the last review, with the same context.

**Model.** This needs a model that is good at reasoning and using tools; `gpt-4.1-mini` is probably too weak.
Compare two or three models available in our region with the evaluation set, on quality and cost.

**Cost.** This is the biggest change in cost. As an example, 20 steps of 35,000 tokens on average is
700,000 input tokens for one review, against at most about 25,000 today. Much of it repeats between
steps, and cached input is usually cheaper. Measure it on real pull requests before turning on
auto review for many repositories.

**Done when** the new review finds clearly more real problems than the diff-only one on at least ten of our own
past pull requests with known problems, without more false alarms.

## 0.7 Setup, auto review and button

**Status:** built, not yet tried in a real organization. Different from this plan:
- *Off* refuses every review. The mode with a button but no automatic review is *On request*.
- The setup page cannot see whether the build account has its permission, so it always shows where to grant it.
- The policy covers the default branch. Other branches and path filters can be added to the policy by hand, and are kept.
- The daily limit still counts for the build account and not for the person who asked.

**Automatic setup.** A list of repositories in the project settings, each with a status and a **Set up** button:
1. Opens a pull request that adds a small `foundry-review.yml`. It does not push to the main branch directly.
2. After the merge, creates the pipeline and the branch policy.
3. Checks the "Contribute to pull requests" permission of the build account. If it is missing, shows
   exactly where to grant it. Granting it ourselves needs permission to manage all security settings
   (`vso.security_manage`), which is too much for this.
4. Shows the state afterwards: working, waiting for merge, missing permission, outdated file or off.

Several repositories can be selected at once. **Remove** deletes the policy and the pipeline that the setup made.

One central pipeline for all repositories would be simpler, but Microsoft's answer is that a policy
cannot pick the pipeline file from the repository of the pull request, and users report that a
pipeline from another repository did not start. So: one small file per repository, with the logic in the task.

**Auto review in the repository rules.** This is a normal build validation policy, visible under
Branch policies, and always optional so it never blocks a merge. Per repository or for the whole project:

| Mode | Result |
|---|---|
| New pull requests (default) | Reviews once, when the pull request opens or stops being a draft. After that only on request |
| Every update | Also reviews after each push |
| On request | The policy is shown but only runs when someone starts it (`manualQueueOnly`) **[seen]** |
| Off | No policy; the button still works if the repository is enabled |

A build policy also starts after each push. In the default mode the task therefore first checks whether it
already reviewed this pull request, and if so stops without calling the model. That costs a short pipeline run
but no tokens. A run started with the button always reviews. If the first review failed, the next push tries again.

Draft pull requests do not start the policy **[docs]**. Path filters are available, for example to skip `docs/`.

**"Review this" button.** Azure DevOps offers extensions the actions menu and a tab on the pull request page,
not a loose button next to Approve **[docs]**. So we make both:
- Menu item **Review with AI**, which starts a review, also for drafts and for commits already reviewed.
- Tab **AI review** with a large button, progress, the last result, findings, tokens used, and a link to the pipeline.

The button starts the pipeline with the pull request number as a parameter. The user needs permission to
queue builds. The daily limit counts for the person who asked.

**Done when** a new repository goes from nothing to a first review without leaving the settings page, except for
merging the pull request and, if needed, granting the one permission.

## 0.8 Work item help that knows the product

**Status:** built, not yet tried in a real organization. Different from this plan:
- One profile per project. Extra pages per area path wait until one page turns out to be too little.
- *Draft it for me* shows the text, and a person saves it in the wiki or a repository.
- The blind comparison on ten real work items still has to be done.

**Layer 1: product profile.** One short Markdown page per project, optionally with extra pages per area path:
what the product does, who uses it, terms, main parts, rules that always apply, definition of ready, and one
or two examples of good work items. It lives in a repository or wiki the team chooses, so changes have a
history. A **Draft it for me** button makes a first version from the wiki, READMEs and recent work items.
A person checks and saves it.

**Layer 2: related items, always included.** Parent, siblings, children and linked items, with title,
state and short text. This alone prevents child items that already exist.

**Layer 3: lookups by the model.** Search work items, wiki and code, and read what it finds. This suits
gaps, child items and improve. Summary stays fast and uses layers 1 and 2 only.

**How it works**
- The backend does the lookups with the user's own token, only reading and only in Azure DevOps.
- The panel shows **Based on**: links to everything that was used.
- Improve may only add a fact if it comes from a source, and shows that source with the change.
- Code search needs Microsoft's Code Search extension and indexes only default branches unless
  configured otherwise **[docs]**. Without it, this layer uses work items and wiki only.

**Done when** colleagues prefer the new answer over the old one in most of ten real work items, compared blind.

## 0.9 Linked repositories

**Status:** built, not yet tried in a real organization. Different from this plan:
- The setup does not suggest links yet. An administrator knows them, or links the whole project.
- Giving a pipeline access to a repository by API needs one more high permission, so someone chooses *Permit* once.

- An administrator links repositories, for example "web shop uses orders API and shared library". The setup
  suggests links based on package references, submodules and pipeline resources.
- The setup adds them to the pipeline file. New projects protect repositories by default, so a pipeline
  can only read repositories that its file names **[docs]**.
- The review tools get a repository name as an extra option. The model first sees a list with one line about each
  repository, then searches where it matters: who calls this endpoint, who uses this message or package?
- Repositories in another project also need rights for the build account, and often a changed organization
  setting. The setup page shows this instead of changing it.
- Before linking, the page warns that people who can read the pull request may see quotes from the linked repository.
- **All repositories** is possible as "link everything in this project". Across projects it stays an explicit
  choice: Microsoft advises against giving pipelines organization-wide access.
- If searching many repositories takes too long, add a nightly overview of interfaces and
  dependencies between repositories. Build that only when measurements show the need.

**Done when** a test pull request that breaks a consumer in another repository gets a comment that names the
file in that repository.

## 1.0 Hardening

**Status:** built: monthly token limit, usage per project and repository, guides, update and way back. A budget alert is
a setting in the Azure portal, described in the administrator guide. Still open, because they need the real organization and people: the
[test plan](docs/test-plan.md), a user from another organization, two weeks of use, and a subscription for team use.

- Security review by a separate agent, focused on: access rules, tokens, text in code or work items that tries
  to steer the model, and linked repositories.
- Test with a real user from another organization, which is still open from phase 0.
- Clean install and upgrade from 0.4 without losing settings; a way back to the previous version.
- Budget alert, monthly token limit for the organization, and usage per project and repository.
- Administrator guide, user guide, and a page about which data goes where.
- Two weeks of use by colleagues, with no open serious problems at the end.
- Run the backend on a subscription that is allowed for team use, not on personal development credit.

## Measuring quality

Build this at the start of 0.6, because every context choice depends on it:
- At least ten past pull requests with known problems, and ten clean ones, to count false alarms.
- Ten work items with a good answer according to the team.
- Compare each with and without context: problems found, false alarms, tokens, time and cost.
- Keep them in `eval/cases`, which Git ignores.

## New permissions

The organization must approve new permissions again, so ask for them as few times as possible.

| Permission | For | Version |
|---|---|---|
| `vso.identity` | Users and groups | 0.5 |
| `vso.project_write` | Backend URL | 0.5 |
| `vso.code_write` | Setup pull request, branch policies | 0.7 |
| `vso.build_execute` | Create and start the pipeline | 0.7 |
| `vso.wiki` | Product context | 0.8 |

Microsoft marks `vso.code_write` and `vso.build_execute` as high privilege **[docs]**. Every token the extension sends to
the backend then carries them, limited by what that user may do. The backend must therefore never store or log tokens,
which is already the case, and its address must be protected as described in 0.5. **Alternative:** put
the setup in a second, small administrator extension. The main extension then does not need
`vso.code_write`. Decide this before 0.7, and certainly before going public.

## Risks

| Risk | Response |
|---|---|
| Cost grows with context | Limits per review, measure first, one automatic review per pull request by default |
| Text in code steers the model | Read-only tools, no internet, no running of code, limited comments, exclusions on every tool |
| Quotes from repositories a reader cannot open | Only linked repositories, with a warning |
| Slow reviews or a queue for agents | Shallow checkout, time limit. The free tier is one job and 1,800 minutes per month **[docs]** |
| A pull request changes its own review pipeline | The policy is advisory; optionally require approval for that file |
| Spikes fail | Each has a fallback: URL stays in the package, manual setup steps, panel shows "not available here" |

## Decisions (2026-12-22)

| Topic | Decision |
|---|---|
| Tenant | Azure DevOps and the backend share one Entra tenant. Reviews still run in pipelines; the backend alternative stays open |
| Default mode | One automatic review for a new pull request, then on request |
| Setup | Inside the main extension. Move it to a separate one before going public |
| Budget | Testing runs on the monthly development credit. Set budgets after measuring real cost. Until then, use strict limits per review and per day |
| Pilot | One project with several connected repositories, which also suits the tests for 0.9 |

Before the pilot sends real code to the model, check where the model deployment processes data, and whether
the team may share that code with it. The development credit is for development and testing, so daily use by the team needs
another subscription.

## Sources

- [Extension points](https://learn.microsoft.com/en-us/azure/devops/extend/reference/targets/overview) and
  [permissions](https://learn.microsoft.com/en-us/azure/devops/extend/develop/manifest)
- [Extension storage](https://learn.microsoft.com/en-us/azure/devops/extend/develop/data-storage)
- [Feature switch example by Microsoft](https://github.com/microsoft/azure-devops-extension-sample/blob/master/src/Examples/Feature/Feature.json)
- [Project properties](https://learn.microsoft.com/en-us/rest/api/azure/devops/core/projects/set-project-properties?view=azure-devops-rest-7.1)
- [Pipeline access to repositories](https://learn.microsoft.com/en-us/azure/devops/pipelines/repos/azure-repos-git) and
  [job tokens](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/access-tokens)
- [One pipeline for many repositories](https://learn.microsoft.com/en-us/answers/questions/5858449/use-dynamic-yaml-in-pipelines)
- [Build policy options](https://github.com/microsoft/terraform-provider-azuredevops/blob/main/website/docs/r/branch_policy_build_validation.html.markdown)
- [Application identities](https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/authentication/service-principal-managed-identity)
- [Function time limits](https://learn.microsoft.com/en-us/azure/azure-functions/functions-scale)
- [Code search](https://learn.microsoft.com/en-us/azure/devops/project/search/functional-code-search)
- [Free pipeline minutes](https://learn.microsoft.com/en-us/azure/devops/pipelines/licensing/concurrent-jobs)
