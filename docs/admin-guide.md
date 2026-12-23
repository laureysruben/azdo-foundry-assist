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
| Feature management (read and write) | Hiding the assistant in projects where it is off |
| Identity (read) | Choosing people and groups, checking group membership |

## Set it up

1. **Organization settings > Extensions > Foundry Assist** (Project Collection Administrators): choose features, people or groups, projects,
   models and limits. Set `MODEL_PRICES` on the Function App to see costs.
2. **Project settings > Extensions > Foundry Assist** (project administrators): choose the product profile and where the model
   may search.
3. On the same page, write the [review rules](../README.md#rules-for-reviews) that count for all repositories, and save.
4. On the same page, set up reviews. Give **Project Build Service** the permission **Contribute to pull requests** first. Start with
   one repository.

Where a project is off, work items and pull requests do not show the assistant at all. The settings pages stay. Saving the settings arranges that, so after updating to 1.0.1 or later
**save the organization settings once, and also the settings of each project that turned the assistant off itself**. If it stays visible or hidden
where it should not, reload and save both again. The page around the work item decides: a work item from another project follows the project
you are in, and outside a project *On by default* decides. The backend always checks the project of the work item.

**Without saved settings, everything is on for everyone.** For a pilot, first turn off *On by default*, and turn on the pilot project.

## Costs

- **Limits**: 50 requests per person and 100 reviews per build account per day, and 20 million tokens per month for the organization. A build
  account normally belongs to one project. You can change each limit in the organization settings.
- At the **monthly limit** no new request starts. A review that already started may go up to 5% over it.
  Each request first reserves an estimate, so the month can briefly look higher. Requests that were cut off keep that estimate, because Azure can still charge them. Refused ones do not.
- **A hard limit** is the number of tokens per minute of the deployment in the Foundry portal. Set it as low as works for you.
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
4. Check that the new version is active. Then deploy the backend, also for a small update. In between, some features do not work, and reviews can end
   with a warning.
5. Reload open Azure DevOps tabs before you change settings. An old tab does not know the new settings.
6. Coming from a version before 1.0.1, save the organization settings once, and the settings of each project that turned the assistant off itself.
   Until then it stays visible there.
7. Use **Test connection**, and open a work item.

Settings stay. The first review after an update can take a few minutes longer, because agents fetch the new task.

## Go back to an earlier version

**Versions before 0.5 have no settings: everyone in the organization can use everything, without a monthly limit.** Versions 0.5 to 0.9 have no
monthly limit. If that is a problem, stop everything (below) instead of going back.

Azure DevOps does not install a lower version number, for the extension and for the review task. So:

1. Check out the commit of the version you want, and **raise** `version` in `extension/vss-extension.json` above the newest one, for example from `1.0.3` to `1.0.4`.
2. For a commit before 1.0, also change `version: { Major, Minor, Patch }` in `extension/build.mjs` to
   `version: { Major: 0, Minor: Major * 100 + Minor, Patch }`. Otherwise pipelines that use `FoundryReview@0` do not get this task.
3. Build, package and upload the extension, then deploy the backend from the same commit.

To go forward again, raise the version once more, for example to `1.0.5`. An older backend ignores settings it does not know, and saving
settings with it removes them, so change nothing in between.

**To stop everything at once**, turn off *On by default* and set projects to *Default* in the organization settings, or stop the Function App. Reviews then
end with a warning and never block a merge.

## Remove it

1. Project settings > Foundry Assist: **Remove from selected** for each repository. Delete `foundry-review.yml` if you like.
2. Uninstall the extension, then delete the Function App with its storage account.

## Problems

| Problem | Cause |
|---|---|
| Settings say "Only administrators" | For the organization you need the permission *Edit instance-level information*, which **Project Collection Administrators** have. For a project you need *Edit project-level information* |
| A review ends with "did not recognize this account" | The message shows the kind of account. Report it: the backend only accepts pipeline accounts |
| A run waits with "needs permission" | Choose **View > Permit** once, for the agent pool or a linked repository |
| A run fails before it starts | The pipeline file names a repository or branch that does not exist or cannot be read. Look at the status on the settings page |
| No comments, but the run succeeded | Read the step *Review pull request*. Often the build account misses **Contribute to pull requests** |
| "Code could not be searched" under an answer | The search service refused, or the Code Search extension is not installed. The number is the answer of Azure DevOps |
| You need the logs of the backend | They need Application Insights (`enableMonitoring`), which a Visual Studio credit subscription should not use |
