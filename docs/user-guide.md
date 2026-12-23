# User guide

Foundry Assist helps with work items and pull requests. It suggests; you decide. An administrator chooses which features
you see.

## Work items

Open a work item and find the group **AI assistant**.

| Button | What you get | What it can change |
|---|---|---|
| Summarize | A summary, decisions, open questions and actions | Nothing |
| Improve | Clearer title, description, steps or criteria | The fields you select, in the form |
| Acceptance criteria | Criteria that can be tested | Adds the ones you select to the form |
| Child items | A split into smaller items | Creates the ones you select, after you confirm |
| Test cases | Steps with expected results | Creates the ones you select, after you confirm |
| Find gaps | Missing dependencies, edge cases and questions | Nothing |

- Check every suggestion, also for facts that nobody gave. The assistant is told to name its source, but it can forget to. You can change the text before you use it.
- Changes in the form are not saved until you save the work item.
- **Based on** lists the profile, work items, wiki pages and code that the answer used. Without that list, the answer
  comes only from this work item.
- It reads with your own permissions, so it never shows you something you could not open yourself.

## Pull requests

The review places comments on lines and one summary, which it keeps up to date. It never approves, rejects or blocks.

- Depending on the repository, it starts for each new pull request, for every update, or only when you ask.
- To ask, choose **Review with AI** in the menu of the pull request, or on its **AI review** tab. This also works for a draft.
- **Based on** under a comment names the code that proves it. A comment can still be wrong: resolve it and go on.
- Acceptance criteria are checked when a work item of the same project is linked to the pull request.
- The summary can name instructions that the change makes out of date, such as a line in `CLAUDE.md`. Update them in the same pull request if it is right.

## When something is wrong

| Message | What to do |
|---|---|
| A limit is reached | Your daily limit resets at midnight UTC. For the monthly limit, ask an administrator |
| Reviews are not set up, or turned off | Ask a project administrator |
| The last review did not finish, or the last run had a problem | Open the pipeline run from the tab. The step **Review pull request** says why |
| The wiki or code could not be searched | The answer is made without it. You may not have access, or the search is not installed |
| No *AI assistant* group, *AI review* tab or *Review with AI* | The assistant is off for this project. Ask an administrator |
| No buttons in the work item | The features are off for this project or for you |
