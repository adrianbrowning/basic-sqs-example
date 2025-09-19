# Building a Scalable AWS SQS Worker with Copilot CLI

This project demonstrates how to build a production-ready AWS SQS worker service using AWS Copilot CLI with advanced customizations through AWS CDK.

## Architecture Diagram

```mermaid
flowchart TB
    A["Custom Domain<br/>(Route53/CF)"] --> B["API Gateway<br/>(REST API)<br/>POST /api/path"]
    B --> C["SQS FIFO Queue<br/>(EventsQueue.fifo)<br/>Content-based Deduplication"]
    C --> D["Long Polling<br/>(20s wait time)"]
    D --> E["Worker ECS Service<br/>(Auto-scaling)<br/>Range: 0-3 instances"]
    E --> F["AWS Secrets Manager<br/>(<secretsManagerName>)"]
    E -.->|Max 3 retries| G["Dead Letter Queue (DLQ)<br/>(.fifo)"]
    G -.-> E
```

This architecture provides a complete message processing pipeline with:
- Custom domain for external access via API Gateway
- FIFO queue ensuring message order and deduplication
- Auto-scaling worker service (0-3 instances based on demand)
- Dead Letter Queue for failed message handling
- Secrets Manager integration for secure configuration

## Project Overview

This project is built using:
- AWS Copilot CLI for infrastructure management
- TypeScript running directly with Node.js 22+
- pnpm workspace for package management
- AWS CDK for advanced infrastructure customization

### Project Structure

```
├── packages/
│   ├── worker/                     # Main worker implementation
│   │   ├── src/
│   │   │   ├── index.ts            # Worker entry point
│   │   └── Dockerfile              # Container definition
│   └── worker_service/             # CDK infrastructure code
│       ├── stack.ts                # CDK stack definition
│       ├── override.ts             # Copilot override entrypoint
│       └── logger.ts               # Utilities
├── copilot/
│   ├── basic-sqs-worker-#/         # Service configuration
│   │   ├── manifest.yml            # Service definition
│   │   └── overrides/              # CDK overrides
│   │       ├── bin/                # Override entrypoint
│   │       ├── cdk.json            # CDK configuration
│   │       └── package.json        # Dependencies
│   └── environments/
│       └── basic-sqs-prod/         # Environment configuration
│           └── manifest.yml        # Environment definition
├── package.json                    # Workspace root
└── pnpm-workspace.yaml             # Workspace definition
```

## Getting Started

### 1. Install AWS Copilot CLI

For macOS:
```bash
brew install aws/tap/copilot-cli
```

For other platforms, check the [official documentation](https://aws.github.io/copilot-cli/docs/getting-started/install/).

### 2. AWS Configuration

```bash
export AWS_PROFILE=Your_Profile;
aws sso login --profile "$AWS_PROFILE";

# Export credentials to environment
eval "$(aws configure export-credentials --profile "$AWS_PROFILE" --format env)"

# Verify credentials
aws sts get-caller-identity
```

## Setting up a Worker Service

### 1. Creating the worker service

```shell
# Set the service name
export SW_NAME=<serviceName>

# Initialize Copilot application
copilot app init <appName> --resource-tags owner=your@email.com,project=yourproject

# Initialize Copilot service
copilot svc init --name "$SW_NAME" -t "Worker Service" --dockerfile packages/worker/Dockerfile

# Create environment
copilot env init -n <envName>

# Deploy environment
copilot env deploy --name <envName>

# Create CDK overrides capability
copilot svc override -n "$SW_NAME" --tool cdk --skip-resources

# Navigate to overrides directory
cd "copilot/$SW_NAME/overrides"
```

### 2. Overrides Package update

```shell
# Install required dependencies
npm i @types/node@22.18.1 aws-cdk@2.1029.0 @aws-sdk/client-ecs@3.886 @aws-sdk/client-api-gateway@3.886 @aws-sdk/client-apigatewayv2@3.886
```

### 3. Update bin/override.ts

Create the stack override implementation:

```ts
#!/usr/bin/env node
import { createStack } from "../../../../packages/worker_service/override"

createStack({
    appName: process.env.COPILOT_APPLICATION_NAME || "",
    envName: process.env.COPILOT_ENVIRONMENT_NAME || "",
    stage: "prod",
    domainName: "your-domain.com",
}).catch(err => {
    process.stderr.write((err as Error).message + "\n");
});
```

Test your CDK override with:
```shell
node_modules/.bin/cdk synth --no-version-reporting
```

### 4. Update manifest.yml

#### Dockerfile Configuration
From:
```yml
image:  
  build: packages/worker/Dockerfile
``` 

to:
```yml
image:
  build:
    dockerfile: packages/worker/Dockerfile
    context: .
``` 

#### Environment Variables
Add these environment variables to the manifest:

```yml
variables:
  SQS_ENDPOINT: https://sqs.${COPILOT_ENVIRONMENT_REGION}.amazonaws.com
```

#### Auto-scaling Configuration
From:
```yml
count: 1       # Number of tasks that should be running in your service.
```

To:
```yml
count:        # Number of tasks that should be running in your service.
  range: 0-3
  queue_delay:
    acceptable_latency: 25m
    msg_processing_time: 5m
  cooldown:
    in: 60s
    out: 900s
```

#### Additional Settings
Append:
```yml
build:
  platform: linux/arm64

subscribe:
  queue:
    delay: 1s
    dead_letter:
      tries: 5
    fifo: true # Configure the default SQS queue to be FIFO.

secrets:
  SM_JSON:
    secretsmanager: <name of your secrets manager>
```

### 5. Deploy

```shell
# First deploy - creates basic resources
copilot svc deploy -n "$SW_NAME"

# Second deploy - completes setup with scaling and API Gateway
copilot svc deploy -n "$SW_NAME"
```

## AWS Secrets Manager Integration

When using a pre-created secret in Secrets Manager, add the following tags:
- `copilot-application` = `<AppName>`
- `copilot-environment` = `<EnvName>`

## Local Development

### Using Docker Directly

For basic local development and testing:

```bash
# Build the Docker image locally
docker build --platform=linux/arm64 -t basic-sqs-test-pnpm -f packages/worker/Dockerfile .

# Run the container interactively
docker run -i basic-sqs-test-pnpm
```

### Using Localstack

For a complete local development environment with SQS:

```bash
# Start the Localstack environment with worker and queue
docker compose -f packages/worker/compose.yaml up

# In another terminal, you can send test messages to the queue
docker compose -f packages/worker/compose.yaml run send-msg-to-queue
```

This setup includes:
- A Localstack container providing SQS
- Automatic queue creation
- Worker service connecting to the local SQS
- Test service for sending messages to the queue

The worker will process messages from the queue and send them to the configured webhook.

#### Environment Configuration

The worker service uses environment variables to adapt to different environments:

- `SQS_ENDPOINT` - Endpoint URL for the SQS service
  - In AWS: `https://sqs.<region>.amazonaws.com` (set automatically in AWS environment)
  - In Localstack: `http://sqs.us-east-1.localhost.localstack.cloud:4566` (set in compose.yaml)

This allows the code to run unchanged in both environments.

## Testing the Deployment

Test your API endpoint with:

```bash
# Set your endpoint URL
export API_URL="https://<myCustomDomain>/<appName>/<envName>/<serviceName>"

# Send a test message
curl -X POST "$API_URL?MessageGroupId=test-group" \
  -H "Content-Type: application/json" \
  -d '{"test":"message","timestamp":"'$(date -u +%Y-%m-%dT%H:%M:%SZ)'"}'

# Check worker logs
copilot svc logs -n "$SW_NAME" --follow
```

## Important Notes

- **Two Deployments Required**: The complete setup requires two deployments. The first creates basic resources, and the second completes the setup with scaling policies and API Gateway integration.

- **Common Issues**:
  - Permissions for Secrets Manager: Add required tags to secrets
  - API Gateway integration: Ensure proper request transformation
  - Auto-scaling from zero: Implemented through custom CloudWatch alarm
  - CDK override errors: Validate with `cdk synth` before deployment

- **Cost Optimization**:
  - ARM-based containers reduce Fargate costs by ~30%
  - Zero-scale efficiency during idle periods
  - FIFO queue deduplication prevents duplicate processing
  - Optimized cooldown times prevent rapid scaling oscillation
