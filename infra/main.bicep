// Function App for the assistant, using managed identity for storage, logging and Foundry.
// Based on Microsoft's Flex Consumption quickstart (function-app-flex-managed-identities).

@description('Azure DevOps organization whose users may call the backend (name only).')
param azdoOrganization string

@description('Marketplace publisher ID of the extension. Sets the allowed browser origin.')
param extensionPublisher string

@description('Name of the existing Foundry resource.')
param foundryAccountName string

@description('Resource group of the Foundry resource, in this subscription.')
param foundryResourceGroup string = resourceGroup().name

@description('Name of the model deployment to use.')
param foundryDeployment string

@description('Other model deployments that an administrator can choose in the settings of the extension.')
param foundryDeployments array = []

@description('Requests each person can make per day (UTC).')
@minValue(1)
param dailySummaryLimit int = 50

@description('Pull request reviews per day (UTC), for each pipeline identity.')
@minValue(1)
param dailyReviewLimit int = 100

@description('Optional prices per million tokens, for cost estimates. Example: {"gpt-4.1-mini":{"input":0.4,"output":1.6}}')
param modelPrices object = {}

param location string = resourceGroup().location

@description('Creates Application Insights. Keep this off on a Visual Studio credit subscription: the credit excludes it, and using an excluded service can suspend the subscription.')
param enableMonitoring bool = false

@minValue(40)
@maxValue(1000)
param maximumInstanceCount int = 40

var token = toLower(uniqueString(resourceGroup().id, location))
var packageContainerName = 'app-package'

var roles = {
  storageBlobDataOwner: 'b7e6dc6d-f1e8-4753-8033-0f276bb0955b'
  storageQueueDataContributor: '974c5e8b-45b9-4653-ba55-5f855dd0fb88'
  storageTableDataContributor: '0a9a7e1f-b9d0-4cc4-a60d-0319b160aaa3'
  monitoringMetricsPublisher: '3913510d-42f4-4e42-8a64-420c390055eb'
}
var storageRoles = [
  roles.storageBlobDataOwner
  roles.storageQueueDataContributor
  roles.storageTableDataContributor
]

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-assist-${token}'
  location: location
}

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = if (enableMonitoring) {
  name: 'log-assist-${token}'
  location: location
  properties: {
    retentionInDays: 30
    sku: { name: 'PerGB2018' }
  }
}

resource insights 'Microsoft.Insights/components@2020-02-02' = if (enableMonitoring) {
  name: 'appi-assist-${token}'
  location: location
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logs.id
    DisableLocalAuth: true
  }
}

resource storage 'Microsoft.Storage/storageAccounts@2023-05-01' = {
  name: 'st${token}'
  location: location
  kind: 'StorageV2'
  sku: { name: 'Standard_LRS' }
  properties: {
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'

    resource packages 'containers' = {
      name: packageContainerName
      properties: { publicAccess: 'None' }
    }
  }
}

resource storageAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for role in storageRoles: {
  name: guid(storage.id, identity.id, role)
  scope: storage
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', role)
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}]

resource insightsAccess 'Microsoft.Authorization/roleAssignments@2022-04-01' = if (enableMonitoring) {
  name: guid(insights.id, identity.id, roles.monitoringMetricsPublisher)
  scope: insights
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roles.monitoringMetricsPublisher)
    principalId: identity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

module foundryAccess 'foundry-access.bicep' = {
  name: 'assist-foundry-access'
  scope: resourceGroup(foundryResourceGroup)
  params: {
    foundryAccountName: foundryAccountName
    principalId: identity.properties.principalId
  }
}

resource plan 'Microsoft.Web/serverfarms@2024-04-01' = {
  name: 'plan-assist-${token}'
  location: location
  kind: 'functionapp'
  sku: { tier: 'FlexConsumption', name: 'FC1' }
  properties: { reserved: true }
}

resource functionApp 'Microsoft.Web/sites@2024-04-01' = {
  name: 'func-assist-${token}'
  location: location
  kind: 'functionapp,linux'
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    serverFarmId: plan.id
    httpsOnly: true
    siteConfig: {
      minTlsVersion: '1.2'
      cors: { allowedOrigins: [ 'https://${toLower(extensionPublisher)}.gallerycdn.vsassets.io' ] }
    }
    functionAppConfig: {
      deployment: {
        storage: {
          type: 'blobContainer'
          value: '${storage.properties.primaryEndpoints.blob}${packageContainerName}'
          authentication: {
            type: 'UserAssignedIdentity'
            userAssignedIdentityResourceId: identity.id
          }
        }
      }
      scaleAndConcurrency: {
        maximumInstanceCount: maximumInstanceCount
        instanceMemoryMB: 2048
      }
      runtime: { name: 'node', version: '22' }
    }
  }
  dependsOn: [ storageAccess ]

  resource settings 'config' = {
    name: 'appsettings'
    properties: union({
      AzureWebJobsStorage__accountName: storage.name
      AzureWebJobsStorage__credential: 'managedidentity'
      AzureWebJobsStorage__clientId: identity.properties.clientId
      AZURE_CLIENT_ID: identity.properties.clientId
      AZDO_ORGANIZATION: azdoOrganization
      FOUNDRY_ENDPOINT: 'https://${foundryAccountName}.openai.azure.com/openai/v1/'
      FOUNDRY_DEPLOYMENT: foundryDeployment
      FOUNDRY_DEPLOYMENTS: join(foundryDeployments, ',')
      DAILY_SUMMARY_LIMIT: string(dailySummaryLimit)
      DAILY_REVIEW_LIMIT: string(dailyReviewLimit)
      MODEL_PRICES: string(modelPrices)
    }, enableMonitoring ? {
      APPLICATIONINSIGHTS_CONNECTION_STRING: insights!.properties.ConnectionString
      APPLICATIONINSIGHTS_AUTHENTICATION_STRING: 'ClientId=${identity.properties.clientId};Authorization=AAD'
    } : {})
  }
}

output functionAppName string = functionApp.name
output backendUrl string = 'https://${functionApp.properties.defaultHostName}'
