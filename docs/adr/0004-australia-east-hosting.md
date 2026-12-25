# 0004: Container Apps job and blob static website in Australia East

Status: Accepted, 2026-12-23. [0016](0016-azure-deployment.md) changes how often it loads, how the data is kept
between runs, and the monitoring. Nothing is deployed, and creating it needs the owner's go-ahead on cost.

## Context

Everything must be in Azure Australia East, defined in Bicep, and cheap at rest. The site is public
and read-only.

## Decision

- A scheduled **Container Apps job** runs the pipeline every 15 minutes, and a daily run loads the
  archive. Running every five minutes would triple the compute and most of the storage operations for
  data that is ten minutes fresher.
- One **storage account** holds the three layers and serves the site from its static website
  endpoint.
- The job uses a **managed identity** to reach storage, so there is no secret to keep.
- The container image is held in **GitHub's container registry**, which is free for public images.
  Azure Container Registry would add about AUD 7.60 a month. The image holds only public code.
- **Application Insights** and Log Analytics collect logs and alerts, with a daily cap.

## Alternatives

- **Azure Static Web Apps.** The usual choice for a static site, but it can be created in only five
  regions, and [Australia East is not one of them](https://github.com/microsoft/azure-skills/blob/main/skills/azure-validate/references/region-availability.md).
- **Azure Functions** on a timer. It would work. A container runs the same image locally and in
  Azure and has no execution time limit to design around for backfills.
- **Container App serving the site.** It offers a free certificate for a custom domain, at the cost
  of a cold start or an always-on replica. This is the fallback if a custom domain is wanted.

## Consequences

- The site has HTTPS on its default Azure address. The static website feature does not support
  HTTPS on a custom domain or custom response headers by itself.
- Storage access is currently a local folder. The Azure storage adapter is still to be written.
