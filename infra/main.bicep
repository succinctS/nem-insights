// Everything that runs the site, all in Australia East. This part costs money (docs/cost-estimate.md).
// GitHub deploys it when the owner starts the Deploy workflow. Run setup.bicep first, once.

@description('Name of the storage account. The public address starts with it. Nobody else in Azure may have it.')
@minLength(3)
@maxLength(24)
param siteName string

@description('The container image to run.')
param image string

@description('When a load starts, in UTC. Prices are on NEMWeb three minutes into 97% of intervals.')
param schedule string = '3-58/5 * * * *'

var location = 'australiaeast'

resource identity 'Microsoft.ManagedIdentity/userAssignedIdentities@2024-11-30' existing = {
  name: 'id-nem-insights-job'
}

resource owner 'Microsoft.Insights/actionGroups@2023-01-01' existing = {
  name: 'ag-nem-insights'
}

resource storage 'Microsoft.Storage/storageAccounts@2025-08-01' = {
  name: siteName
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: {
    accessTier: 'Hot'
    // The site has its own public address. Everything else needs an identity, never a key.
    allowBlobPublicAccess: false
    allowSharedKeyAccess: false
    defaultToOAuthAuthentication: true
    minimumTlsVersion: 'TLS1_2'
    supportsHttpsTrafficOnly: true
  }

  resource blobs 'blobServices' = {
    name: 'default'
    properties: {
      staticWebsite: { enabled: true, indexDocument: 'live.html' }
      // The job replaces one 50 MB file 288 times a day. Keeping old copies would cost more than
      // everything else here, and all of it can be loaded from AEMO again.
      deleteRetentionPolicy: { enabled: false }
      isVersioningEnabled: false
    }

    resource site 'containers' = {
      name: '$web'
    }

    resource lake 'containers' = {
      name: 'lake'
    }
  }
}

resource logs 'Microsoft.OperationalInsights/workspaces@2025-02-01' = {
  name: 'log-nem-insights'
  location: location
  properties: {
    sku: { name: 'PerGB2018' }
    retentionInDays: 30
    workspaceCapping: { dailyQuotaGb: json('0.1') }
  }
}

resource environment 'Microsoft.App/managedEnvironments@2025-07-01' = {
  name: 'cae-nem-insights'
  location: location
  properties: {
    appLogsConfiguration: { destination: 'azure-monitor' }
    // Only pay for what runs. A dedicated profile, a private endpoint or a maintenance window would
    // each add a management fee of about AUD 110 a month.
    workloadProfiles: [{ name: 'Consumption', workloadProfileType: 'Consumption' }]
  }
}

resource toLogs 'Microsoft.Insights/diagnosticSettings@2021-05-01-preview' = {
  name: 'to-log-analytics'
  scope: environment
  properties: {
    workspaceId: logs.id
    logs: [
      { category: 'ContainerAppConsoleLogs', enabled: true }
      { category: 'ContainerAppSystemLogs', enabled: true }
    ]
  }
}

resource job 'Microsoft.App/jobs@2025-07-01' = {
  name: 'job-nem-insights'
  location: location
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: { '${identity.id}': {} }
  }
  properties: {
    environmentId: environment.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Schedule'
      // Azure does not wait for one run to end before it starts the next, so end it in time.
      replicaTimeout: 270
      replicaRetryLimit: 0
      scheduleTriggerConfig: {
        cronExpression: schedule
        parallelism: 1
        replicaCompletionCount: 1
      }
    }
    template: {
      containers: [
        {
          name: 'load'
          image: image
          resources: { cpu: json('0.25'), memory: '0.5Gi' }
          env: [
            { name: 'NEM_STORAGE_URL', value: storage.properties.primaryEndpoints.blob }
            { name: 'AZURE_CLIENT_ID', value: identity.properties.clientId }
          ]
        }
      ]
    }
  }
}

resource silence 'Microsoft.Insights/scheduledQueryRules@2023-12-01' = {
  name: 'alert-no-fresh-prices'
  location: location
  kind: 'LogAlert'
  properties: {
    displayName: 'NEM insights has had no fresh prices for an hour'
    description: 'No load in the last hour has published new prices. The guide says what to look at: docs/deployment.md'
    severity: 2
    enabled: true
    scopes: [logs.id]
    // Azure would otherwise refuse this rule until the first run has written a line.
    skipQueryValidation: true
    evaluationFrequency: 'PT15M'
    windowSize: 'PT1H'
    criteria: {
      allOf: [
        {
          // One row if there was no such line, and none if there was. The words are in job.py.
          query: 'ContainerAppConsoleLogs | where Log contains "site published" | summarize loads = count() | where loads == 0'
          timeAggregation: 'Count'
          operator: 'GreaterThan'
          threshold: 0
          failingPeriods: { numberOfEvaluationPeriods: 1, minFailingPeriodsToAlert: 1 }
        }
      ]
    }
    autoMitigate: true
    actions: { actionGroups: [owner.id] }
  }
}

@description('The public address of the site.')
output site string = storage.properties.primaryEndpoints.web
