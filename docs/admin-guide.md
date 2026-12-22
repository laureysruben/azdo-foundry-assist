# Administrator guide

The [README](../README.md) has the commands to create and deploy the backend and to package the extension.

## Permissions of the extension

An organization administrator approves these once for the whole organization. The extension can never do more than the person
who uses it.

| Permission | For |
|---|---|
| Work items (read and write) | Reading the work item, creating child items and test cases |
| Code (read and write), Build (read and execute) | Setting up reviews and starting them |
| Wiki (read), Project and team (read) | Background for answers, list of projects |
| Identity (read) | Choosing people and groups, checking who is an administrator |

## Set it up

1. **Organization settings > Extensions > Foundry Assist** (Project Collection Administrators): choose features, people or groups, projects,
   models and limits. Set `MODEL_PRICES` on the Function App to see costs.
2. **Project settings > Extensions > Foundry Assist** (project administrators): choose the product profile and where the model
   may search.
3. On the same page, set up reviews. Give **Project Build Service** the permission **Contribute to pull requests** first. Start with
   one repository.

**Without saved settings, everything is on for everyone.** For a pilot, first turn off *On by default*, and turn on the pilot project.

## Costs

- **Limits**: 50 requests per person and 100 reviews per project per day, and 20 million tokens per month for the organization. You can change
  each in the organization settings. At the monthly limit everything stops. Requests that run at that moment still finish.
- **Usage** shows tokens and estimated costs by feature, and for administrators by project and repository.
- **An alert by Azure**: in the Azure portal, open **Cost Management > Budgets** for the resource group with the Foundry
  resource, and add a budget with an email alert at 50, 80 and 100 percent. A budget warns; it does not stop anything.

To lower the cost of reviews: fewer rounds with `maxLookups` in `.foundry-review.json`, fewer linked repositories, reviews **On request**, or
a cheaper model for one feature.

## Update

Going from 0.4 or later straight to the newest version is fine.

1. Note the installed version, and keep its `.vsix` file and the commit it was built from.
2. Upload the new extension.
3. Approve the new permissions under **Organization settings > Extensions**. Until then the old version stays active.
4. Check that the new version is active. Then deploy the backend. In between, some features do not work.
5. Reload open Azure DevOps tabs before you change settings. An old tab does not know the new settings.
6. Use **Test connection**, and open a work item.

Settings stay. The first review after an update can take a few minutes longer, because agents fetch the new task.

## Go back to an earlier version

Azure DevOps does not install a lower version number. So:

1. Check out the commit of the version you want, and **raise** `version` in `extension/vss-extension.json` above the newest one.
2. Build, package and upload the extension, then deploy the backend from the same commit.

An older backend ignores settings it does not know. Saving settings with it removes them, so change nothing until you are
back on the new version. Pipeline files with linked repositories keep working.

**To stop everything at once**, turn off *On by default* and set projects to *Default* in the organization settings, or stop the Function App. Reviews then
end with a warning and never block a merge.

## Remove it

1. Project settings > Foundry Assist: **Remove from selected** for each repository. Delete `foundry-review.yml` if you like.
2. Uninstall the extension, then delete the Function App with its storage account.

## Problems

| Problem | Cause |
|---|---|
| Settings say "Only administrators" | For the organization you must be in **Project Collection Administrators**, for a project you need *Edit project-level information* |
| A review ends with "not recognized" | The log of the Function App shows `accountType` and the reason |
| A run waits with "needs permission" | Choose **View > Permit** once, for the agent pool or a linked repository |
| A run fails before it starts | The pipeline file names a repository or branch that does not exist or cannot be read. Look at the status on the settings page |
| No comments, but the run succeeded | Read the step *Review pull request*. Often the build account misses **Contribute to pull requests** |
| "This search is not available" in logs | The search service refused, or Code Search is not installed |
