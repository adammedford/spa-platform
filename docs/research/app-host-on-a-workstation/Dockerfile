# The rig's image: Playwright's Linux builds of Chromium, Firefox and WebKit, plus certutil (to write
# NSS stores) and openssl (to make the throwaway authorities). Built and run on a workstation only;
# nothing here is part of the gateway. Version pinned to the Playwright the repository's e2e project
# resolves (Microsoft.Playwright 1.63.0).
FROM mcr.microsoft.com/playwright:v1.63.0-noble
RUN apt-get update && apt-get install -y --no-install-recommends libnss3-tools openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /rig
RUN npm init -y >/dev/null && npm install playwright@1.63.0 >/dev/null
