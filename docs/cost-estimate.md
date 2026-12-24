# Monthly cost estimate

**About AUD 5 a month**, or about AUD 8 if other products in the same subscription have already used
the free compute allowance. Nothing is deployed, so the current cost is zero.

Prices are Azure's public pay-as-you-go rates for Australia East in AUD, from the
[Azure Retail Prices API](https://prices.azure.com/api/retail/prices) on 23 December 2026. They are
before GST. Usage figures are assumptions, to be replaced with measurements after deployment.

| Item | Usage | Rate | AUD a month |
| --- | --- | --- | ---: |
| Pipeline compute | 2,880 runs of 40 s at 0.5 vCPU and 1 GiB | Within the free allowance | 0.00 |
| Storage reads | 5 million | 0.0066 per 10,000 | 3.30 |
| Storage writes | 90,000 | 0.0829 per 10,000 | 0.75 |
| Data stored | 5 GB after one year | 0.0301 per GB | 0.15 |
| Container image | GitHub's registry, public image | Free | 0.00 |
| Logs | Under 5 GB | First 5 GB free | 0.00 |
| Data sent to visitors | Under 100 GB | First 100 GB free | 0.00 |
| **Total** | | | **4.20** |

## Choices that keep it low

- No database server and no API, so nothing is billed while idle.
- The job runs every 15 minutes. Every five minutes would add about AUD 7 in storage operations and
  use 96% of the free compute allowance.
- The site is static files on the storage account that already holds the data.
- GitHub holds the container image. Azure's Basic registry would add AUD 7.63.

## What could move the number

- **Free compute allowance.** Container Apps includes 180,000 vCPU-seconds and 360,000 GiB-seconds
  per subscription each month. This job uses 57,600 and 115,200, about a third. If the allowance is
  already used, compute costs about AUD 3.65. That comes from USD 0.000034 per vCPU-second and
  USD 0.000004 per GiB-second, at the 1.507 exchange rate implied by Azure's own AUD prices.
- **Traffic.** The free 100 GB may be shared with other products. Past it, each GB costs about
  AUD 0.17 to 0.18.
- **Storage reads.** Each run re-reads up to two days of five-minute files. Skipping days with nothing
  new would remove much of this line.
- **Open live pages.** Each asks for new data once a minute, which is one storage read. A page left open
  all month costs about AUD 0.03, so 100 of them would add about AUD 3.
- **Custom domain.** Not included. See [ADR 0004](adr/0004-australia-east-hosting.md).

A budget alert at AUD 15 should be deployed with the infrastructure.
