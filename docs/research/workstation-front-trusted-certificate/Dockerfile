# The rig's image (#1899): Playwright 1.63.0's Linux builds of Chromium, Firefox and WebKit, the
# .NET SDK the hermetic cell is built with, certutil (NSS stores), openssl and faketime (the
# throwaway authorities and an expired leaf), and the dev server. Built and run on a workstation
# only; nothing here is part of the gateway. The build context is a directory holding `tree/`: a
# clean export of the repository with front-cell-trusted.patch applied (build.sh makes it).
FROM mcr.microsoft.com/dotnet/sdk:10.0 AS sdk
FROM mcr.microsoft.com/playwright:v1.63.0-noble
RUN apt-get update && apt-get install -y --no-install-recommends libnss3-tools openssl ca-certificates faketime \
    && rm -rf /var/lib/apt/lists/*
COPY --from=sdk /usr/share/dotnet /usr/share/dotnet
RUN ln -s /usr/share/dotnet/dotnet /usr/bin/dotnet
ENV DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
WORKDIR /rig
RUN npm init -y >/dev/null && npm install playwright@1.63.0 vite@8.4.4 >/dev/null
COPY tree /cell
RUN cd /cell && dotnet build tests/e2e -v minimal
