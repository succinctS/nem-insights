// Run once by the owner, in a new resource group. Nothing here costs money (docs/deployment.md).
// It makes the two identities, says who is told when something goes wrong, and sets the budget.
// The parts that do cost money are in main.bicep, which GitHub deploys.

@description('Where Azure sends its alerts. It is kept in Azure, not in the repository.')
param alertEmail string

@description('Azure writes when a month is forecast to cost more than this, in the currency of your bill.')
@minValue(1)
param monthlyBudget int = 15

@description('First month of the budget. Azure does not let it change. To run this again in a later month, give the first value.')
param budgetStart string = '${utcNow('yyyy-MM')}-01'

@description('Who GitHub says is signing in when the main branch deploys. The numbers are the ids of the owner and the repository, so another repository that takes the same name is refused.')
param githubSubject string = 'repo:succinctS@64288109/nem-insights@1508433295:ref:refs/heads/main'

var location = 'australiaeast'
var contributor = 'b24988ac-6180-42a0-ab88-20f7382dd24c'
var storageBlobDataContributor = 'ba92f5b4-2d11-453d-a403-e96b0029c9fe'

// GitHub signs in as this. It can change this resource group and nothing else, and cannot give
// anyone access. There is no password to keep.
resource deployer 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' = {
  name: 'id-nem-insights-deploy'
  location: location

  resource github 'federatedIdentityCredentials' = {
    name: 'github-main'
    properties: {
      issuer: 'https://token.actions.githubusercontent.com'
      audiences: ['api://AzureADTokenExchange']
      subject: githubSubject
    }
  }
}

resource mayDeploy 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, deployer.id, contributor)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', contributor)
    principalId: deployer.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

// The scheduled job signs in as this. It can read and write files in this group's storage.
resource job 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' = {
  name: 'id-nem-insights-job'
  location: location
}

resource mayStore 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, job.id, storageBlobDataContributor)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', storageBlobDataContributor)
    principalId: job.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource owner 'Microsoft.Insights/actionGroups@2023-01-01' = {
  name: 'ag-nem-insights'
  location: 'global' // Azure offers no Australian region for these. It holds only the address.
  properties: {
    groupShortName: 'nem'
    enabled: true
    emailReceivers: [{ name: 'owner', emailAddress: alertEmail, useCommonAlertSchema: true }]
  }
}

resource budget 'Microsoft.Consumption/budgets@2024-08-01' = {
  name: 'budget-nem-insights'
  properties: {
    category: 'Cost'
    amount: monthlyBudget
    timeGrain: 'Monthly'
    timePeriod: { startDate: budgetStart }
    notifications: {
      forecast: {
        enabled: true
        operator: 'GreaterThan'
        threshold: 100
        thresholdType: 'Forecasted'
        contactEmails: [alertEmail]
      }
      reached: {
        enabled: true
        operator: 'GreaterThanOrEqualTo'
        threshold: 100
        thresholdType: 'Actual'
        contactEmails: [alertEmail]
      }
    }
  }
}

@description('Set these three as variables of the GitHub repository. None of them is a secret.')
output AZURE_CLIENT_ID string = deployer.properties.clientId
output AZURE_TENANT_ID string = deployer.properties.tenantId
output AZURE_SUBSCRIPTION_ID string = subscription().subscriptionId
