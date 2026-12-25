# The pipeline and the built site in one image, so that a run can publish both (ADR 0016).
FROM node:22-slim AS site
WORKDIR /site
COPY site/package.json site/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY site ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
COPY pyproject.toml README.md ./
COPY src src
RUN pip install --no-cache-dir ".[azure]"
COPY --from=site /site/dist site
RUN useradd --create-home nem
USER nem
ENV NEM_DATA_DIR=/home/nem/data NEM_SITE_DIR=/app/site
ENTRYPOINT ["nem"]
CMD ["job"]
