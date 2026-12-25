# Putting the site online

This guide creates the site in your own Azure subscription. The first three steps are free. The cost starts
at step 4: see the [estimate](cost-estimate.md). The reasons behind the design are in
[ADR 0016](adr/0016-azure-deployment.md).

You need to be **Owner** of an Azure subscription, and have the
[Azure CLI](https://learn.microsoft.com/cli/azure/install-azure-cli) on your computer. Run the commands in
this repository's folder.

## 1. Prepare Azure, once

Sign in, and make a resource group. Everything goes into it, so deleting it later removes everything.

```bash
az login
az group create --name rg-nem-insights --location australiaeast
```

Allow the subscription to use these services:

```bash
az provider register --wait --namespace Microsoft.App
az provider register --wait --namespace Microsoft.Storage
az provider register --wait --namespace Microsoft.OperationalInsights
az provider register --wait --namespace Microsoft.Insights
```

Then create the two identities, the budget and the address for alerts. Put your own email address in:

```bash
az deployment group create --resource-group rg-nem-insights --name setup --template-file infra/setup.bicep --query properties.outputs --parameters alertEmail=you@example.com
```

It prints three ids for the next step. The address stays in Azure and is not written to the repository.

## 2. Tell GitHub, once

In the repository on GitHub, open **Settings → Secrets and variables → Actions → Variables** and add four
repository variables. None of them is a secret.

| Variable | Value |
| --- | --- |
| `AZURE_CLIENT_ID` | From step 1 |
| `AZURE_TENANT_ID` | From step 1 |
| `AZURE_SUBSCRIPTION_ID` | From step 1 |
| `SITE_NAME` | The start of the public address: 3 to 24 lower-case letters and numbers |

The name must be free across all of Azure. This says whether it is:

```bash
az storage account check-name --name YOURNAME
```

## 3. Look before you create

On GitHub, open **Actions → Deploy → Run workflow**, leave it on **preview**, and run it. It lists what Azure
would create, and changes nothing. It is also the first time Azure itself checks the templates.

## 4. Deploy

First check that Microsoft Defender for Storage is off for your subscription, because it could add AUD 15 to 110
a month: in the [Azure portal](https://portal.azure.com), open **Microsoft Defender for Cloud → Environment
settings**, choose the subscription, and look at **Storage**.

Then run the workflow again with **deploy**. From here Azure charges you.

The first time, it stores the container image on GitHub and then stops, because GitHub makes a new image
private. Make it public, once: on GitHub, open **your profile → Packages → nem-insights → Package settings →
Change visibility**. Then run **deploy** again.

> A public image lets anyone read the pipeline's Python code that is inside it, even while this repository is
> private. It holds no passwords and no data. GitHub does not let you make it private again.
> [ADR 0016](adr/0016-azure-deployment.md) has the alternatives.

The run's summary shows the site's address.

## 5. Wait for the first load

The first load asks AEMO for about 1,500 files, no faster than one a second, and makes four weeks of tables
from them. It takes a little over an hour, spread over about 13 runs. Until then the address shows an error.

Within about half an hour Azure emails you that there have been no fresh prices for an hour. That is expected
this once, and shows that the alert works. A second email says when it is over.

## Afterwards

**To publish a change,** merge it into `main`, then run **Deploy** with **deploy**. Merging alone changes
nothing in Azure. The site shows the change within five minutes. If the change is to how the tables are made,
the four weeks are made again over the next hour, with prices staying fresh meanwhile.

**To see what the job has been doing,** open `job-nem-insights` in the Azure portal and choose **Execution history**. To read its messages, open `log-nem-insights`, choose **Logs**, and run:

```kusto
ContainerAppConsoleLogs
| where TimeGenerated > ago(2h)
| project TimeGenerated, Log
| order by TimeGenerated desc
```

**To take it all down,** and stop the cost:

```bash
az group delete --name rg-nem-insights
```

## If an alert comes

It means that no load in the last hour has published prices less than half an hour old. The site stays up,
shows the last data and says how old it is. Look at the job's messages, as above.

| Message | Meaning | What to do |
| --- | --- | --- |
| `its newest prices are from …` | AEMO has published nothing newer | Wait. Look at [NEMWeb](https://www.nemweb.com.au/REPORTS/CURRENT/DispatchIS_Reports/) to confirm it |
| `NEMWeb refused the request` | AEMO's site is limiting requests | Wait. Each run tries again, and carries on from where it stopped |
| `not loaded`, then an error | AEMO may have changed a file | Fix the code. The weekly feed check on GitHub may name the column |
| `another run saved first` | Two runs overlapped | Nothing, unless it repeats |
| `ManagedIdentityCredential` or `AuthorizationPermissionMismatch` | The job's identity may not use the storage | Run step 1's last command again |
| None at all | The job is not starting | Look at its execution history. Azure may be unable to fetch the image |

If the saved data itself is damaged, delete `state.tar` from the `lake` container. The next run starts again
from the beginning, and the site stays as it is for the hour that takes.

## If setting up fails

- **The budget is refused.** Azure can take two days to allow budgets in a new subscription. Try again then.
- **The budget's start date is refused** when you run the setup again in a later month. Azure does not let it
  change, so give the first one: add `budgetStart=2027-01-01`, with the month you first ran it.
- **GitHub cannot sign in to Azure.** Check the three ids. Azure trusts only the `main` branch of this
  repository.
