# 0004: Container Apps job and blob static website in Australia East

Status: Proposed, 2026-12-23. Nothing is deployed.

## Context

Everything must be in Azure Australia East, defined in Bicep, and cheap at rest. The site is public
and read-only.

## Decision

- A scheduled **Container Apps job** runs the pipeline every five minutes, and a daily run loads the
  archive.
- One **storage account** holds the three layers and serves the site from its static website
  endpoint.
- The job uses a **managed identity** to reach storage, so there is no secret to keep.
- **Application Insights** and Log Analytics collect logs and alerts, with a daily cap.

## Alternatives

- **Azure Static Web Apps.** The usual choice for a static site, but it can be created in only five
  regions. Microsoft's documentation should be checked again before deployment, because Australia
  East was not among them at last check, and the shared rule allows only Australia East.
- **Azure Functions** on a timer. It would work. A container runs the same image locally and in
  Azure and has no execution time limit to design around for backfills.
- **Container App serving the site.** It offers a free certificate for a custom domain, at the cost
  of a cold start or an always-on replica. This is the fallback if a custom domain is wanted.

## Consequences

- The site has HTTPS on its default Azure address. The static website feature does not support
  HTTPS on a custom domain or custom response headers by itself.
- Storage access is currently a local folder. The Azure storage adapter is still to be written.
