# Where data goes

## What the model gets

| Feature | Data |
|---|---|
| Work items | Type, title, description, steps and criteria of the open work item. The product profile. Titles and states of parent, sibling, child and linked items in the same project, with the description of the parent and linked ones. Results of searches in work items, wiki and code of the project |
| Reviews | Changed lines, title and description of the pull request, linked work items of the same project, the review rules, team files such as `AGENTS.md`, `CLAUDE.md` and Copilot instructions, folder names, and the files and search results that the model asks for, also from linked repositories |
| Draft of the profile | README files, up to 15 wiki pages and 40 recent work items of the project |

The model is a deployment in your own Foundry resource. Its **deployment type** decides where Microsoft processes the data:
*Standard* in the region, *Data Zone* in the European Union or United States, *Global* anywhere. Check this, and the
[terms of Microsoft](https://learn.microsoft.com/en-us/azure/ai-foundry/responsible-ai/openai/data-privacy), before you use real data.

The review rules in the project settings go to the pipeline that runs the review. The backend gives them to any build account of the
organization that asks, so do not write secrets there.

## What is left out

- Files that `.foundry-review.json` on the target branch excludes, for reviews, code search, wiki search and the profile draft.
- Lock files, build output and common secret files such as `.env`, `*.pem` and `*.key`.
- Everything in projects where the assistant is off, and everything that the person or build account cannot read. Someone who writes
  their own requests can name another project, so *off* is a setting and not a lock.

A password inside an ordinary file is **not** recognized. Keep secrets out of repositories and work items.

## What the backend keeps

All in Table storage of your own Function App. It keeps no work item text, code, questions, answers or tokens.

| Table | Contents | Kept |
|---|---|---|
| `assistsettings` | Settings, and who changed what and when | Until you delete it |
| `assistusage` | Requests per user ID per day, tokens per month (used and reserved) | Until you delete it |
| `assistmetrics`, `assistplaces` | Requests and tokens per day by feature and model, and by project and repository, without people | Until you delete it |
| `assistoutcomes` | How many suggestions were shown and used per day, without people | Until you delete it |

The logs of the Function App hold user IDs, feature, duration, tokens and error codes. They never hold content.

## Who can see answers

Only the person who asked, until they save something. Review comments are visible to everyone who can read the pull request. They
can **quote linked repositories**, also for people without access to those.
