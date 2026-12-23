# azdo-foundry-assist

Azure DevOps Services extension that uses your own Microsoft Foundry model.
The assistant sits in the work item form. It can summarize, improve texts, write acceptance criteria,
split work into child items, write test cases and find gaps. Nothing is saved or created until you
choose it. A pipeline task can also review pull requests.

[User guide](docs/user-guide.md) · [Administrator guide](docs/admin-guide.md) · [Where data goes](docs/data.md) ·
[Test plan](docs/test-plan.md) · [Plan](PLAN-1.0.md)

| Folder | Contents |
|---|---|
| `extension/` | The panel on the work item form |
| `api/` | Azure Function: checks the caller, calls Foundry, checks the answer |
| `shared/` | Request and response format used by both |
| `infra/` | Bicep template for the Function App and its permissions |

## Develop

The same in every shell. In PowerShell, use `npm.cmd` if scripts are blocked.

```
npm ci
npm test
npm run typecheck
```

`npm run coverage` adds a coverage report.

## Deploy

You need Node.js 22.12 or newer, the Azure CLI, Azure Functions Core Tools 4, a Foundry
resource with a deployed model, a Marketplace publisher, and an Azure role that may assign roles.

Run everything from the project folder, in one terminal window, so the values from step 1 stay
available. The PowerShell commands work in Windows PowerShell 5.1 and PowerShell 7.

### 1. Sign in and fill in your values

Check that `az account show` lists the subscription you want to use.

macOS or Linux:

```bash
az login
az account show --output table

RESOURCE_GROUP="<resource-group>"
ORGANIZATION="<azure-devops-organization>"
PUBLISHER="<marketplace-publisher>"
FOUNDRY="<foundry-resource>"
FOUNDRY_GROUP="<foundry-resource-group>"
DEPLOYMENT="<model-deployment>"
```

PowerShell:

```powershell
az login
az account show --output table

$ResourceGroup = "<resource-group>"
$Organization = "<azure-devops-organization>"
$Publisher = "<marketplace-publisher>"
$Foundry = "<foundry-resource>"
$FoundryGroup = "<foundry-resource-group>"
$Deployment = "<model-deployment>"
```

### 2. Preview the backend

This compiles the template and lists what it would create, without creating anything.

macOS or Linux:

```bash
az deployment group what-if -g "$RESOURCE_GROUP" -f infra/main.bicep \
  -p azdoOrganization="$ORGANIZATION" extensionPublisher="$PUBLISHER" \
     foundryAccountName="$FOUNDRY" foundryResourceGroup="$FOUNDRY_GROUP" \
     foundryDeployment="$DEPLOYMENT"
```

PowerShell:

```powershell
az deployment group what-if -g "$ResourceGroup" -f infra/main.bicep `
  -p "azdoOrganization=$Organization" "extensionPublisher=$Publisher" `
     "foundryAccountName=$Foundry" "foundryResourceGroup=$FoundryGroup" `
     "foundryDeployment=$Deployment"
```

Application Insights is off by default. Add `enableMonitoring=true` for a team pilot, but not
on a Visual Studio credit subscription: the credit excludes it, and using an excluded
service can suspend the subscription.

### 3. Create the backend

Run the command from step 2 again with `create` instead of `what-if`. The `outputs` section
shows `functionAppName` and `backendUrl`. Save both:

macOS or Linux:

```bash
FUNCTION_APP="<functionAppName>"
export BACKEND_URL="<backendUrl>"
```

PowerShell:

```powershell
$FunctionApp = "<functionAppName>"
$env:BACKEND_URL = "<backendUrl>"
```

### 4. Deploy the code

macOS or Linux:

```bash
npm ci
npm run build -w api
cd api/dist
func azure functionapp publish "$FUNCTION_APP" --javascript
cd ../..
```

PowerShell:

```powershell
npm.cmd ci
npm.cmd run build -w api
cd api/dist
func azure functionapp publish "$FunctionApp" --javascript
cd ../..
```

### 5. Package the extension

macOS or Linux:

```bash
npm run build -w extension
npm run package -w extension -- --publisher "$PUBLISHER"
```

PowerShell (use `npm.cmd`, because PowerShell can drop the `--` when it runs plain `npm`):

```powershell
npm.cmd run build -w extension
npm.cmd run package -w extension -- --publisher "$Publisher"
```

The `.vsix` file is in `extension/dist-package`. Raise `version` in
`extension/vss-extension.json` for every upload after the first.

### 6. Install it

1. Upload the `.vsix` at https://marketplace.visualstudio.com/manage and share it with your
   organization. Keep it private.
2. In Azure DevOps, install it from Organization settings > Extensions > Shared.
3. Open a work item and select **Summarize** in the "AI assistant" group.

### Update to a newer version

Get the latest code with `git pull`, set the values from steps 1 and 3 again if you opened a new
window, and repeat steps 4, 5 and 6.

From 0.4 to a later version, follow [the administrator guide](docs/admin-guide.md#update): upload the extension first,
approve its new permissions, and only then update the backend.

## Settings

Organization settings > Extensions > **Foundry Assist** tests the connection and shows token use per
feature. Members of **Project Collection Administrators**, and others with the permission *Edit instance-level
information*, can also change there:

- which features are on, and whether everyone or only selected people and groups can use them
- which projects can use the assistant, and whether new projects can
- the model for each feature, the daily limits, and the monthly token limit of the organization

They also see the usage per project and repository

Project settings > Extensions > **Foundry Assist** lets project administrators turn the assistant or single
features off for their project. They cannot turn on what the organization turned off. Pull request reviews
run as a pipeline account, so they are limited by project and not by people.

Changes apply from the next request. A change in who belongs to a group can take five minutes. Until you
save something, everything is on for everyone.

These app settings on the Function App hold the defaults:

| Setting | Meaning |
|---|---|
| `FOUNDRY_DEPLOYMENT` | The default model deployment |
| `FOUNDRY_DEPLOYMENT_<FEATURE>` | Another deployment for one feature: `SUMMARY`, `IMPROVE`, `CRITERIA`, `CHILDREN`, `TESTS`, `GAPS` or `REVIEW`. The model must support structured outputs |
| `FOUNDRY_DEPLOYMENTS` | Other deployments that administrators can choose, separated by commas |
| `DAILY_SUMMARY_LIMIT` | Requests per person per day (default 50) |
| `DAILY_REVIEW_LIMIT` | Pull request reviews per day for each pipeline identity (default 100) |
| `MONTHLY_TOKEN_LIMIT` | Tokens in and out for the whole organization per calendar month (default 20,000,000). Everything stops at this limit |
| `MODEL_PRICES` | Prices per million tokens for the cost estimate, as JSON: `{"my-deployment":{"input":0.4,"output":1.6}}`. Look up the current prices of your model |

Creating the backend again with the Bicep template replaces settings you changed by hand.

## Knowledge of the product

For each work item, the model also gets:

- The **product profile**: one Markdown page about what the product does, who uses it, its terms and rules. Choose it in
  the project settings. **Draft it for me** writes a first version from the wiki, README files and recent
  work items. It does not save it: check it, then add it to your wiki or a repository.
- The parent, sibling, child and linked work items in the same project.

For **Improve**, **Child items** and **Find gaps** it can also search work items, the wiki and the code of the project, a few
times per question. Each of these can be turned off in the project settings. Code search needs Microsoft's
[Code Search](https://marketplace.visualstudio.com/items?itemName=ms.vss-code-search) extension, and leaves out what
`.foundry-review.json` in that repository excludes.

Everything is read with the permissions of the person who asks. The panel lists what the answer is **based on**. An
improvement may only add a fact when it names one of those sources.

## Pull request reviews

Project settings > Extensions > **Foundry Assist** lists the repositories of the project. A project administrator:

1. Gives the project's **Build Service** account **Contribute to pull requests** (once, the page links to it).
2. Selects repositories and **Save and set up selected**. This opens a pull request with `foundry-review.yml`.
3. Merges it, then selects the repository and the same button again. This creates the pipeline and an
   **optional** build policy on the default branch.

| Automatic review | When it reviews |
|---|---|
| New pull requests (default) | Once, when the pull request opens or stops being a draft. The pipeline also starts after a push, but then stops without using tokens |
| Every update | Also after every push |
| On request | Only when someone asks for it |
| Off | Never. The backend also refuses requests, and the policies of the pipeline are switched off |

**Review with AI** in the menu of a pull request, and on its **AI review** tab, starts a review at any time, also for a
draft or a commit that was reviewed before. It needs the permission to queue builds.

Setting up needs the permissions to push a branch, create pipelines and edit policies. To do it by hand instead, add this
file, a pipeline for it, and an optional build policy:

```yaml
trigger: none
pool:
  vmImage: ubuntu-latest
steps:
  - checkout: self
    fetchDepth: 1
  - task: FoundryReview@0
```

The model sees the changed lines, the linked work items, and what your team wrote down about how it works (see
[Rules for reviews](#rules-for-reviews)). It can also list folders, search and read files in the checked-out code, to find
for example callers that the change breaks. It then checks its own findings a second time and drops the ones it
cannot prove. With `checkout: none` it reviews only the changed lines.

The task comments on at most 10 lines per run and keeps one summary up to date, with the acceptance criteria that are
covered and the tokens used. It does not repeat its comments, skips drafts, and never fails the build. After a new push it
reviews only the files that changed since its last review. Settings for one repository go in `.foundry-review.json` in the
root of the **target** branch. A change to it therefore only counts after it is merged:

```json
{ "instructions": "Money is always in cents.", "exclude": ["generated/**"], "maxComments": 5, "maxLookups": 12 }
```

`maxLookups` is the number of rounds in which the model can look something up, at most 12. More rounds find more and cost
more; 0 reviews only the changed lines.

Lock files, build output and common secret files (`.env`, `*.pem`, `*.key` and similar) are never sent.
Other files in the repository can be, not only changed ones, so exclude folders that your team may not share with the model.
A path in `exclude` starts at the top folder. Use `**/appsettings.json` for a file in any folder.

People who can change `foundry-review.yml` in a pull request also control what that build does, like with
any pipeline. They can then read every repository that the build account can read, linked ones included. To check such changes
before the merge, add yourself under **Automatically included reviewers** in the branch policy, for the path `/foundry-review.yml`.
That does not stop the run itself, so only link repositories that everyone who can push here may read.
Reviews cannot be started from the menu for a pull request from a fork.

### Rules for reviews

| Where | For |
|---|---|
| **Project settings > Foundry Assist > Review rules for all repositories** | General rules, for every repository in the project |
| `instructions` in `.foundry-review.json` | Rules for one repository, such as one with only SQL. These win where they contradict the general rules |
| `AGENTS.md`, `CLAUDE.md` | How the team works. Also read in the folders of the changed files, for those folders |
| `.github/copilot-instructions.md` | The same, for the whole repository |
| `.github/instructions/*.instructions.md` | Only when `applyTo` matches a changed file |
| `CONTRIBUTING.md`, `README.md` | Background |

The model treats the first two as rules, and the files as background: it can report clear violations of them. All files come from the
**target** branch. It gets at most 6,000 characters of each file and 30,000 of all files together, from the top of this table down. With changes in more
than 50 folders, it looks in the 50 with the most changes. The log of the run names what was left out. The model does not follow links
in a file to other files.

When a change makes a rule or file out of date, the summary says so. Nothing changes by itself: update the text yourself, preferably in the same
pull request.

### Other repositories

A change can break code in another repository. Under **Also reads** on the same settings page, choose the repositories
that reviews of a repository may read, at most 19, or **Link everything in this project**. This changes the pipeline file, so it
takes a pull request again. The first run then waits until someone chooses **Permit** on the page of that run.

- People who can read the pull request see quotes from the linked repositories, also without access to them.
- Each linked repository uses the exclusions in its own `.foundry-review.json`.
- Repositories in another project also need rights for the build account and **Limit job authorization scope to current
  project** turned off. A project where the assistant is off is never read.
- When the code of a linked repository cannot be fetched, the review goes on without it and the log says so. But when
  Azure DevOps cannot find the repository or branch at all, for example after a rename, the pipeline does not start. The settings page then
  says that the pipeline file differs: select the repository and save again.
- In a pipeline file made by hand, check out each linked repository with `path: s/linked-<repository ID>`.

## Checking quality

Run the evaluation set before you deploy changed prompts or another model. It uses your own `az login`,
which needs the **Cognitive Services User** role on the Foundry resource:

```bash
export FOUNDRY_ENDPOINT="https://<foundry-resource>.openai.azure.com/openai/v1/" FOUNDRY_DEPLOYMENT="<deployment>"
npm run evaluate -w eval
```

```powershell
$env:FOUNDRY_ENDPOINT = "https://<foundry-resource>.openai.azure.com/openai/v1/"; $env:FOUNDRY_DEPLOYMENT = "<deployment>"
npm.cmd run evaluate -w eval
```

Add your own cases as JSON files in `eval/cases`, in the format of `eval/examples`. Git ignores that
folder, so real work items stay on your computer. Add `-- --verbose` to see the answers.

Compare review settings or models on past pull requests, without posting anything. Give a local clone, the target
and the source, once with and once without `--diff-only`:

```bash
npm run review-local -w eval -- ../my-repository <target-commit> <source-commit> --with=../other-repository
```

The settings page shows how many suggestions people used, changed or ignored. For review comments, resolve
useful ones as **Resolved** and others as **Won't fix**, then count them with:

```bash
npm run review-stats -w eval -- <organization> <project> <repository>
```

## Security notes

- The backend asks Azure DevOps who owns each token. A 200 answer is not enough: organizations
  with public projects answer invalid tokens with 200 and an anonymous identity.
- Until an administrator limits it, every user of the configured organization can use the backend, up to a
  daily limit per person. The limit is 50 and resets at midnight UTC. Failed requests count too.
- The backend checks the settings for every request and refuses it when it cannot. Hidden buttons are only
  a convenience. Group and administrator membership comes from Azure DevOps.
- The request itself says which project it is for. Someone who writes their own requests can name another
  project, so turning a project off is a setting and not a security boundary. Limits on people are one, and
  only pipeline accounts can ask for reviews. Someone who can run their own pipeline can still act as one,
  within the daily limit for reviews.
- The storage account holds one row per person per day: their Azure DevOps user ID and a count.
  If the count cannot be checked, requests are refused.
- The backend address is fixed when the extension is built. Extension settings can be changed by
  ordinary members, who could otherwise send everyone's sign-in tokens to their own server.
- Work item text and model output are never logged, and Foundry is told not to store responses.

## Known limits

- Only the title, description and repro steps are read. Comments and other fields are not.
- The answer may appear all at once, because something between the backend and the browser can
  hold it back until it is complete.
