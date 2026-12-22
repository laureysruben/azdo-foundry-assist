# azdo-foundry-assist

Azure DevOps Services extension that uses your own Microsoft Foundry model.
Phase 0 adds one button to the work item form that streams a summary. See [PLAN.md](PLAN.md).

| Folder | Contents |
|---|---|
| `extension/` | The panel on the work item form |
| `api/` | Azure Function: checks the caller, calls Foundry, streams the answer |
| `shared/` | Request and response format used by both |
| `infra/` | Bicep template for the Function App and its permissions |

## Develop

    npm install
    npm test            # or: npm run coverage
    npm run typecheck

## Deploy

You need the Azure CLI, Azure Functions Core Tools, a Foundry resource with a deployed
model, a Marketplace publisher, and an Azure role that may assign roles.

1. Create the backend. The output shows `functionAppName` and `backendUrl`.

       az deployment group create -g <resource-group> -f infra/main.bicep \
         -p azdoOrganization=<organization> extensionPublisher=<publisher> \
            foundryAccountName=<foundry-resource> foundryResourceGroup=<its-group> \
            foundryDeployment=<deployment>

   Application Insights is off by default. Add `enableMonitoring=true` for a team pilot, but not
   on a Visual Studio credit subscription: the credit excludes it, and using an excluded
   service can suspend the subscription.

2. Deploy the code.

       npm run build -w api
       cd api/dist && func azure functionapp publish <functionAppName> --javascript

3. Package the extension, then upload the `.vsix` at https://marketplace.visualstudio.com/manage
   and share it with your organization. Keep it private.

       BACKEND_URL=<backendUrl> npm run build -w extension
       npm run package -w extension -- --publisher <publisher>

4. Install it from Organization settings > Extensions > Shared, then open a work item.

Raise `version` in `extension/vss-extension.json` for every upload.

## Security notes

- The backend asks Azure DevOps who owns each token. A 200 answer is not enough: organizations
  with public projects answer invalid tokens with 200 and an anonymous identity.
- Every user of the configured organization can use the backend. Per-user limits come in phase 1.
- Work item text and model output are never logged, and Foundry is told not to store responses.

## Known limits

- Only the title and description are read. Bugs in some processes keep their text in
  "Repro Steps", which is not included yet.
