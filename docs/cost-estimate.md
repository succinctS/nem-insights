# Monthly cost estimate

**About AUD 1.50 a month**, or AUD 6 to 10 if other products in the same subscription have already used
the free compute allowance. Nothing is deployed, so the current cost is zero.

Prices are Azure's public pay-as-you-go rates for Australia East in AUD, from the
[Azure Retail Prices API](https://prices.azure.com/api/retail/prices) on 25 December 2026. They are
before GST. What a run uses was measured on 25 December 2026, with the real container at its size in Azure,
a real day of AEMO's files and Microsoft's storage emulator.

| Item | Usage | Rate | AUD a month |
| --- | --- | --- | ---: |
| Alert | One rule, checked every 15 minutes | 0.7534 a month | 0.75 |
| Storage requests | 8,766 runs, each with 7 writes, 1 list and 1 read | 0.0829 per 10,000 writes or lists | 0.62 |
| Data stored | 3 GB after one year | 0.0301 per GB | 0.09 |
| Pipeline compute | 37 s a run at 0.25 vCPU and 0.5 GiB | Within the free allowance | 0.00 |
| Container image | GitHub's registry, public image | Free | 0.00 |
| Logs | Under 5 GB | First 5 GB free | 0.00 |
| Data sent to visitors | Under 100 GB | First 100 GB free | 0.00 |
| **Total** | | | **1.46** |

## Choices that keep it low

- No database server and no API, so nothing is billed while idle.
- What one run leaves for the next is a single file. Reading thousands of small ones was AUD 3.43 of the
  AUD 4.82 estimated before, for a third as many loads.
- The container is the smallest there is. Twice the size takes 19 seconds instead of 32, and a fifth more of the
  free allowance.
- The site is static files on the storage account that already holds the data.
- GitHub holds the container image. Azure's Basic registry would add AUD 7.63.

## What could move the number

- **Free compute allowance.** Container Apps includes 180,000 vCPU-seconds and 360,000 GiB-seconds
  per subscription each month. This job uses 81,000 and 162,000, or 45%. A run could take 82 seconds on
  average before the allowance ran out. Azure does not say whether it also counts the time to fetch the image.
  If the allowance is already used, compute costs AUD 4.50 to 8.50. That comes from USD 0.000034 per
  vCPU-second and USD 0.000004 per GiB-second, at the 1.507 exchange rate implied by Azure's own AUD prices.
- **Microsoft Defender for Storage.** It is off unless someone turned it on for the subscription. If it is on, it
  adds AUD 15 a month for this storage account. If it also scans uploads for malware, it adds about AUD 95 more,
  because the job replaces a 48 MB file 288 times a day.
- **Traffic.** The free 100 GB may be shared with other products. Past it, each GB costs about
  AUD 0.17 to 0.18.
- **Open live pages.** Each asks for new data once a minute, which is one storage read. A page left open
  all month costs about AUD 0.03, so 100 of them would add about AUD 3.
- **Years of data.** Every finished day is kept, about 8 MB each, so storage grows by about AUD 0.09 a month for
  each year of them.

## A web address of your own

The estimate uses the address Azure gives the site, which has HTTPS. A static website on a storage account has
no HTTPS on a custom domain by itself, so an address of your own needs something in front of it.

| Way to show it | Extra AUD a month | Trade-off |
| --- | ---: | --- |
| Link to it from an existing website, or show it there in a frame | 0 | The page keeps Azure's address |
| A small Container App that serves the site and sleeps when idle | 0 to 3.50 | The first visitor after a quiet spell waits for it to start |
| The same, always awake | 10 to 12 | Nothing to wait for |
| Azure Front Door | 53 | Also a global cache, which this site does not need |

The Container App has a free certificate. Its cost depends on how much of the free allowance the pipeline and
other products leave. The upper figure for sleeping assumes it is awake two hours a day.

## If it costs more than expected

The setup makes a budget of AUD 15 a month. Azure sends an email when a month is heading over it, and again if it
gets there. A budget warns, but does not stop anything. To stop the cost, delete the resource group as the
[guide](deployment.md) says.
