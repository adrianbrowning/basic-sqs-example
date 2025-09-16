#FROM --platform=linux/arm64 public.ecr.aws/docker/library/node:22.18.0-alpine3.22 AS base
#LABEL authors="adrianbrowning"
#RUN apk add --update dumb-init
#RUN npm install -g pnpm
#USER node
#WORKDIR /app
#
#
## Install production dependencies only
#FROM --platform=linux/arm64 base AS deps
#USER node
#WORKDIR /app
#
## Copy workspace configuration files
#COPY --chown=node:node pnpm-workspace.yaml ./
#COPY --chown=node:node package.json ./
#COPY --chown=node:node pnpm-lock.yaml ./
#
## Create packages directory
#RUN mkdir -p packages/worker
#
## Copy worker package files
#COPY --chown=node:node ./packages/worker/package.json ./packages/worker/
#COPY --chown=node:node ./packages/worker/tsconfig.json ./packages/worker/
#
## Display directory structure for debugging
#RUN echo "Workspace structure:"
#
## Install dependencies with workspace support
#RUN pnpm install --frozen-lockfile
#
## Combine production only node_modules with compiled javascript files.
#FROM --platform=linux/arm64 base AS final
##RUN apk add --update dumb-init
#USER node
#WORKDIR /app
#
## Create src directory and copy files
#RUN mkdir -p /app/src
#COPY --chown=node:node ./packages/worker/package.json .
#COPY --chown=node:node packages/worker/src /app/src
#
## Copy dependencies from deps stage - place them in the parent folder where Node.js will find them
#COPY --chown=node:node --from=deps /app/packages/worker/node_modules /app/node_modules
#
## List files for debugging
#RUN tree
#
## Set working directory to src
#WORKDIR /app
#
## List files for debugging
#RUN ls -la && echo "Contents of /app:" && cd /app && ls -la
#
## Display final structure for debugging
#CMD [ "dumb-init", "pnpm", "start" ]
#


FROM --platform=linux/arm64 public.ecr.aws/docker/library/node:22.18.0-alpine3.22 AS base
LABEL authors="adrianbrowning"
RUN apk add --update dumb-init aws-cli
RUN npm install -g pnpm
USER node
WORKDIR /app


# Install production dependencies only
#FROM --platform=linux/arm64 base AS deps
#USER node
#WORKDIR /app

# Copy workspace configuration files
COPY --chown=node:node pnpm-workspace.yaml ./
COPY --chown=node:node package.json ./
COPY --chown=node:node pnpm-lock.yaml ./

# Create packages directory
RUN mkdir -p packages/worker

# Copy worker package files
COPY --chown=node:node ./packages/worker/package.json ./packages/worker/
COPY --chown=node:node ./packages/worker/tsconfig.json ./packages/worker/


# Install dependencies with workspace support
RUN pnpm install --frozen-lockfile


# Create src directory and copy files
COPY --chown=node:node ./packages/worker/src/ ./packages/worker/src

# List files for debugging
RUN tree

# Set working directory to src
WORKDIR /app/packages/worker

# List files for debugging
RUN tree

# Display final structure for debugging
CMD [ "dumb-init", "pnpm", "start" ]

