# Test plan: from 0.4.0 to 1.0.0

Everything here needs a real Azure DevOps organization, so automated tests could not check it. Work from top to bottom. Parts 1 to 5
matter most; the later parts can wait for another day.

**Write down** per test: OK, or what you saw instead, with a screenshot or log. Leave tokens and customer data out.

**Stop** and look into it first when: the backend answers people who should have no access, a review shows an excluded file,
or the tokens in *Usage* rise much faster than you expect.

## Before you start

- [ ] Look up the **deployment type** of the model in the Foundry portal, and check that your team may send its code there. See
      [Where data goes](data.md). Until that is clear, use only a test repository.
- [ ] You need: Project Collection Administrator, a pilot project with at least two repositories, and a **colleague** who is no administrator.
- [ ] Check that the project can run pipelines on agents by Microsoft. An organization without that grant sees "No hosted
      parallelism". Then use an agent pool of your own.
- [ ] Create a **test repository** in the pilot project with: some code, a function that is used in a second file, a file
      `private/secret.txt` with the text `DO-NOT-SEND`, and `.foundry-review.json` with `{ "exclude": ["private/**"] }`.
- [ ] Set the **tokens per minute** of the deployment in the Foundry portal to about 300,000, as a brake on costs. If reviews end with
      "could not answer", raise it.
- [ ] Create a budget with an email alert in the Azure portal ([Costs](admin-guide.md#costs)).

## Part 1. The review task of 0.4.0

Do this **before** you update. It tells whether the build account is accepted at all, which everything after it needs.

- [ ] **1.1** Repositories > the test repository > Security: give **Project Build Service** the permission *Contribute to pull requests*.
- [ ] **1.2** Add this as `foundry-review.yml` on the main branch, and create a pipeline from it (save, do not run):

  ```yaml
  trigger: none
  pool:
    vmImage: ubuntu-latest
  steps:
    - checkout: none
    - task: FoundryReview@0
  ```

- [ ] **1.3** Branch policies of the main branch > Build validation: add the pipeline as **optional**.
- [ ] **1.4** Open a pull request with an obvious bug, such as a division by a value that can be zero.
      Expected: a comment on that line and one summary.

**Send back:** the log of the step *Review pull request*, also when it works. If it fails with 401, check the version of the backend. The review parts
below will fail too, so do parts 2 to 4 and 6 first.

## Part 2. Update to 1.0.0

One jump from 0.4.0 is fine. On the work laptop, in the project folder:

```powershell
git fetch
git switch feat/1.0
git pull
```

- [ ] **2.1** Set the values from steps 1 and 3 of the [README](../README.md#deploy) again. Then **package and upload the extension** (steps 5 and 6).
- [ ] **2.2** Organization settings > Extensions: approve the new permissions. Expected: work items, code, build, wiki, identity, project, and from 1.0.1 on feature management.
- [ ] **2.3** Only then **deploy the backend** (step 4). Reload all open Azure DevOps tabs.
- [ ] **2.4** Organization settings > Foundry Assist > **Test connection**. Expected: "Everything works", and usage of 0.4.0 is still there.
      *This month* starts at zero with this version, so it is lower than the table.
- [ ] **2.5** Open a work item and select **Summarize**. Expected: works as before.

**Send back:** a screenshot of the permissions, and any error in 2.4 or 2.5.

## Part 3. Settings and access (0.5)

- [ ] **3.1** Turn off *On by default*, set the pilot project to **On**, save, reload. Expected: saved, with a line under *Latest changes*.
- [ ] **3.2** Open a work item in another project. Expected (1.0.2): no "AI assistant" group at all. A pull request there has no *AI review* tab and no
      *Review with AI* in its menu. In the pilot project all three are still there.
      Also untick *Use the assistant in this project* in the project settings of the pilot, and save. Expected: gone there too. Tick it again, and save.
- [ ] **3.3** The colleague opens Organization settings > Foundry Assist. Expected: only administrators can see the settings.
- [ ] **3.4** The colleague opens Project settings > Foundry Assist as an ordinary member. Expected: refused. As project administrator: allowed.
- [ ] **3.5** Limit *Improve* to one **person** (you). Expected: the colleague does not see that button.
- [ ] **3.6** Limit it to an **Azure DevOps group** with the colleague in it. Expected: the button appears within five minutes.
- [ ] **3.7** The same with an **Entra group**, and with a group **inside** a group. This is the least certain part.
- [ ] **3.8** Turn off *Test cases* in the project. Expected: gone in that project only.
- [ ] **3.9** Set *Requests per person per day* to 1. Expected: your next request says that a limit is reached, because you already made some today. Set it back.
- [ ] **3.10** Set *Tokens per month* to 1. Expected: every request is refused with a clear message. Set it back.
- [ ] **3.11** Change a setting in two tabs, and save both. Expected: the second one says that someone else changed it.

**Send back:** which of 3.4, 3.6 and 3.7 behave differently.

## Part 4. Work items that know the product (0.8)

- [ ] **4.1** Pick three real work items with little text. Use *Improve* and *Find gaps*, and save the answers. This is the "before".
- [ ] **4.2** Project settings > Foundry Assist > **Draft it for me**. Expected: a page with facts from your wiki and README files, and TODO lines.
- [ ] **4.3** Correct it, save it in the wiki as `Product-profile.md`, choose that place and file, and save.
      First try a wrong file name. Expected: "does not exist", and nothing is saved.
- [ ] **4.4** Repeat 4.1 on the same items. Expected: better answers, with **Based on** links that open the right pages.
- [ ] **4.5** Use *Find gaps* on an item about something that another work item, the wiki or the code describes. Expected: that source is in the list.
      If a search did not work, a line under the answer says which one and with which number. Send that.
- [ ] **4.6** Search for text that is only in `private/secret.txt`, by naming it in a work item. Expected: never in the answer.
- [ ] **4.7** Link a work item from another project. Expected: never in the answer or under *Based on*.
- [ ] **4.8** A new, unsaved work item. Expected: works, without related items.

**Send back:** the before and after of one item if you may share it, otherwise your opinion, and the seconds that *Find gaps* takes.

## Part 5. Reviews of the whole repository (0.6 and 0.7)

Use the test repository. Remove the pipeline and policy of part 1 first, so that only the new setup is there. Keep the file.

- [ ] **5.1** Project settings > Foundry Assist. Expected: the list of repositories, and the test repository says that the file differs.
- [ ] **5.2** Select it, choose *New pull requests* and **Save and set up selected**. Expected: a link to a pull request. Merge it, deleting its branch.
- [ ] **5.3** Select it again and save again. Expected: "ready", a pipeline in the folder *Foundry Assist*, and an optional policy on the main branch.
- [ ] **5.4** Open a pull request that changes a function in a way that breaks the **other file**. If the run waits, choose
      **View > Permit**. Expected: a comment that names the other file, and tokens in the summary.
- [ ] **5.5** Push another commit. Expected: the run stops at once with "already reviewed", without using tokens.
- [ ] **5.6** The menu of the pull request > **Review with AI**. Expected: a message that it started. Also check the **AI review** tab: progress and result.
- [ ] **5.7** The same button as the **colleague**. Expected: works with permission to queue builds, otherwise a clear message.
- [ ] **5.8** Put an acceptance criterion in a linked work item that the change does not cover. Expected: the summary says so. Push a second commit and ask
      again. Expected: the criteria are still there.
- [ ] **5.9** Change `private/secret.txt` in a pull request too. Expected: `DO-NOT-SEND` is not in any comment, and the summary does not name the file.
- [ ] **5.10** Delete one comment of the review, and ask for a review again. Expected: that comment does not come back, and there is still one summary.
- [ ] **5.11** Change the mode to *Every update*, then *On request*, then *Off*, then back. After each, look at the branch policy. Expected: automatic, manual,
      disabled, enabled again. With *Off*, the button says that reviews are turned off.
- [ ] **5.12** Search in a repository with committed build output, if you have one. Expected: the review finds matches in the source.
- [ ] **5.13** Rules (1.0.3). In the project settings, write the general rule `Every new function needs a comment that starts with GENERAL.` and save. Put
      `"instructions": "New functions need no comment. Every new SQL query needs a comment that starts with OWN."` in `.foundry-review.json` on the main
      branch, next to `exclude`. Open a pull request with a new function and a new query, both without comments. Expected: a remark about the query,
      and none about a comment for the function. Take `instructions` out again, and ask for a review. Expected: a remark about the function.
- [ ] **5.14** Outdated instructions (1.0.3). Put `This project uses version 1 of the API.` in `CLAUDE.md` on the main branch, and open a pull request that moves
      the code to version 2. Expected: the summary names `/CLAUDE.md` as out of date. Then update `CLAUDE.md` in the same pull request.
      Expected after a new review: not named anymore.
- [ ] **5.15** Last: **Remove from selected**. Expected: it names the pipeline it will delete, and leaves the file and pipelines made by hand.

**Send back:** the log of 5.4 and 5.6, and a screenshot of 5.1 and 5.3. If the menu or tab stays empty, open the browser console (F12) and
send the errors.

## Part 6. Quality and cost

- [ ] **6.1** Choose five past pull requests where you know what was wrong, and five without problems. Run each twice, with a local clone:

  ```powershell
  az login
  $env:FOUNDRY_ENDPOINT = "https://<foundry-resource>.openai.azure.com/openai/v1/"; $env:FOUNDRY_DEPLOYMENT = "<deployment>"
  npm.cmd run review-local -w eval -- ..\my-repository <target-commit> <source-commit>
  npm.cmd run review-local -w eval -- ..\my-repository <target-commit> <source-commit> --diff-only
  ```

  Nothing is posted. You need the role *Cognitive Services User* on the Foundry resource.
- [ ] **6.2** Fill in this table:

  | Pull request | Known problem found | False alarms | Tokens in / out | Without context: found, false, tokens |
  |---|---|---|---|---|
  | | | | | |

- [ ] **6.3** Set `MODEL_PRICES`, and compare *Usage* with **Cost Management** in Azure a day later.

**Send back:** the table. With it we can choose the budget, the number of lookups and perhaps another model for reviews.

## Part 7. Linked repositories (0.9)

- [ ] **7.1** Set up a repository again as in 5.2, and choose a second repository under **Also reads**. Expected: a warning about quotes, and a new pull request. Merge it,
      deleting its branch. Then select the repository and save once more. Expected: "ready".
- [ ] **7.2** Open a pull request that breaks something the second repository uses, such as an endpoint. Choose **Permit** when the run waits.
      Expected: a comment that names the file in the second repository.
- [ ] **7.3** Put `private/` rules in the second repository too, and repeat. Expected: nothing from that folder.
- [ ] **7.4** Rename the second repository. Expected: the settings page says that the file differs. Note whether a run still starts.
- [ ] **7.5** Optional: link a repository in **another project**. Expected: the page explains what is needed, and it works after that.
- [ ] **7.6** Optional: locally, add `--with=..\second-repository` to the command of 6.1.

**Send back:** the logs of 7.2 and 7.4.

## Part 8. Agents of your own (only if you use them)

- [ ] **8.1** Fill in the agent pool, set up a repository, and review a pull request.
- [ ] **8.2** On **Windows**: add a harmless program named `git.exe` to the pull request, for example a copy of `whoami.exe`. Expected: the review works
      normally and never runs it.
- [ ] **8.3** Review a pull request in repository A, then one in B on the same agent. Expected: nothing from A in the review of B.

## Part 9. Before calling it 1.0

- [ ] **9.1** Someone from **another organization** opens the backend address and sends a request with their own token. Expected: 401. This matters most if your
      organization has **public projects**. Then do this test before you let others in.
- [ ] **9.2** Not tomorrow: [go back to an earlier version](admin-guide.md#go-back-to-an-earlier-version) once and forward again, outside working hours, because 0.4.0
      has no access rules. Expected: settings are still there.
- [ ] **9.3** Two weeks of use by colleagues, without open serious problems.
- [ ] **9.4** A subscription that is allowed for daily team use. The development credit is only for development and testing.
