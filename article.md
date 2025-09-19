# Building a Scalable AWS SQS Worker with Copilot CLI

This article documents my journey of building a production-ready AWS SQS worker service using AWS Copilot CLI. The goal was to create a scalable, resilient worker that processes messages from SQS queues with proper error handling, auto-scaling, secrets management, and a custom API Gateway endpoint.


### Architecture Diagram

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

In this project, I've built a worker service using:
- AWS Copilot CLI for infrastructure management
- TypeScript running directly with Node.js 22+
- pnpm workspace for package management
- AWS CDK for advanced infrastructure customization

The final implementation achieves:
- A fully configured SQS FIFO queue worker service
- Dead Letter Queue support for error handling
- Dynamic auto-scaling based on queue load
- AWS Secrets Manager integration
- API Gateway with custom domain integration

Let's walk through how I built this system step by step.

## AWS Copilot CLI - The Foundation

[AWS Copilot CLI](https://aws.github.io/copilot-cli/docs/overview/) is a developer tool designed to help build, release, and manage containerized applications on AWS. It simplifies the process of deploying production-ready infrastructure while giving you the flexibility to customize when needed.

### Installation

You can easily install Copilot CLI using the instructions from the [official documentation](https://aws.github.io/copilot-cli/docs/getting-started/install/):

For macOS:
```bash
brew install aws/tap/copilot-cli
```

For other platforms, you can download the binary directly from GitHub releases.


## Project Structure: pnpm Workspace with TypeScript

This project is built as a pnpm workspace, allowing for better package management across multiple related packages. TypeScript is used throughout, running directly with Node.js 22+ for improved developer experience and type safety.

The workspace is structured as follows:
- `packages/worker`: The main worker implementation
- `packages/worker_service`: CDK code for infrastructure customization
- `copilot/`: Copilot service definitions

<!-- PLACEHOLDER: Add visual of project structure/directory tree -->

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

TypeScript runs directly without transpilation, leveraging Node.js 22+ support for ES modules and TypeScript.

## Setting Up the Copilot Worker Service

The journey started with initializing a Copilot app and setting up a worker service:

```bash
# Initialize Copilot app
copilot app init <appName>
# Initialize worker service
copilot init -n <serviceName> -t "Worker Service"
# Initialize environment
copilot env init -n <envName>
# Deploy environment
copilot env deploy --name <envName>
```

The worker service is configured in the `manifest.yml` file, which defines the resources, scaling behavior, and other settings for the service.

### AWS Console Resources

**ECS Service View:**
- Service: <serviceName>
- Platform: linux/arm64
- CPU: 256 units / Memory: 512 MiB
- Desired count: 0-3 (dynamic scaling)
- Auto-scaling policies visible in service configuration

**SQS Queue View:**
- Main FIFO queue with content-based deduplication
- Dead Letter Queue configuration with retry count
- Message visibility timeout: 60 seconds
- Delivery delay: 1 second

**CloudWatch Alarms:**
- "queue-has-one-visible" alarm monitoring SQS depth
- Threshold: ≥1 message triggers scaling to exactly 1 task

**Secrets Manager:**
- Secret with required Copilot tags
- Tags: copilot-application, copilot-environment

**API Gateway:**
- REST API with direct SQS integration
- Custom domain routing rule

### Local Development

For local development and testing, I use Docker to simulate the worker environment:

```bash
# Build the Docker image locally
docker build --platform=linux/arm64 -t basic-sqs-test-pnpm -f packages/worker/Dockerfile .

# Run the container interactively
docker run -i basic-sqs-test-pnpm
```

### Testing CDK Overrides

Before deploying, I test my CDK overrides to ensure they'll work correctly:

```bash
# Navigate to the overrides directory
cd "copilot/<serviceName>/overrides"

# Synthesize CloudFormation template
node_modules/.bin/cdk synth --no-version-reporting
```

This command validates the CDK code and shows the exact CloudFormation that will be generated. It helps catch errors early and confirm that all resources (SQS queues, scaling policies, API Gateway) are correctly defined before deployment.

## Adding Dead Letter Queue Support

One critical feature for production reliability is Dead Letter Queue (DLQ) support. This allows failed messages to be moved to a separate queue after a certain number of processing attempts, preventing infinite retry loops and making error handling more robust.

I implemented DLQ support in two ways:

1. In the Copilot manifest:
```yaml
subscribe:
  queue:
    delay: 1s
    dead_letter:
      tries: 5
    fifo: true # Configure the default SQS queue to be FIFO.
```


2. In the CDK override:

- `this.queueName` - this is the computed name in the format `<appName>-<envName>-<serviceName>`.

```typescript

transformEventsQueue() {
    const eventsQueue = this.template.getResource("EventsQueue") as sqs.CfnQueue;

    // Create a Dead Letter Queue (DLQ)
    const deadLetterQueue = new sqs.Queue(this, 'EventsDLQ', {
        queueName: `${this.queueName}-EventsDLQ.fifo`,
        fifo: true,
        encryption: sqs.QueueEncryption.KMS_MANAGED,
    });

    // Add the Dead Letter Queue (DLQ) configuration
    eventsQueue.redrivePolicy = {
        maxReceiveCount: 3, // Messages are sent to DLQ after 3 failed receive attempts
        deadLetterTargetArn: deadLetterQueue.queueArn,
    };

    return eventsQueue;
}
```

This ensures that messages that fail processing after the specified number of attempts are moved to the DLQ for inspection and debugging.

<!-- PLACEHOLDER: Add visualization of DLQ pattern and message lifecycle -->

### Message Processing Example

The worker is designed to handle various message formats and environments. It uses environment variables to configure connections to SQS in both production and local development scenarios:

```typescript
// SQS client configuration (worker/src/index.ts)
const SQS_ENDPOINT = process.env.SQS_ENDPOINT;

const sqs = new SQSClient({
    endpoint: SQS_ENDPOINT,
    region: REGION 
});

// Sample message processing from worker/src/index.ts
while (running) {
    const messages = await receiveBatch();

    if (!messages || messages.length === 0) {
        await sleep(IDLE_BACKOFF_MS);
        continue;
    }

    // Process each message
    for (const msg of messages) {
        if (!msg.ReceiptHandle || !msg.MessageId) {
            continue;
        }
        const stopHeartbeat = startVisibilityHeartbeat(msg);

        try {
            const payload = parseBody(msg);

            // Check if this is a DLQ test message
            if (typeof payload === 'string' && payload.toLowerCase().includes('dlq') ||
                typeof payload === 'object' && payload && JSON.stringify(payload).toLowerCase().includes('dlq')) {
                console.log(`[message ${msg.MessageId}] DLQ test detected - intentionally failing`);
                throw new Error('DLQ test - intentionally failing message processing');
            }

            await postToWebhookWithRetry(WEBHOOK_URL, payload);
            await postToWebhookWithRetry(WEBHOOK_URL, process.env.SM_JSON ?? "AWS SM - Not found");

            // Delete message individually once processing is complete
            await deleteMessage(msg.ReceiptHandle);
            console.log(`[message ${msg.MessageId}] processed and deleted successfully`);
        } catch (err) {
            // Let SQS redrive via DLQ based on its redrive policy; we do NOT delete on failure.
            console.error(`[message ${msg.MessageId}] failed:`, err);
        } finally {
            await stopHeartbeat();
        }
    }
}
```

**Message Lifecycle:**

1. Worker long-polls SQS queue (20s wait time)
2. Each message receives visibility heartbeat extension
3. Message payload is parsed from JSON or text
4. Processing occurs (webhook API call in this example)
5. On success: Message is deleted from queue
6. On failure: Message returns to queue, retries until sent to DLQ

**DLQ Pattern:**

The system includes intentional error handling to test DLQ functionality. Any message containing "dlq" will automatically fail processing. After the configured retry count (5 attempts), these messages move to the Dead Letter Queue for analysis.

## Implementing Dynamic Scaling

Auto-scaling is essential for cost efficiency and performance. Initially, I attempted to configure scaling through the manifest.yml file:

```yaml
count:
  range: 0-3
  queue_delay:
    acceptable_latency: 25m
    msg_processing_time: 5m
  cooldown:
    in: 60s
    out: 900s
```

While this works for basic scaling, I wanted a more responsive scaling strategy that could quickly scale from zero when messages appear in the queue. After exploring different options, I found that creating a custom CloudWatch alarm through CDK was the best approach.

I implemented this in the `addOneMessageScaleOut` method in the `stack.ts` file:

```typescript
public addOneMessageScaleOut(params: { queueName: string; ecsServiceResourceId: string }): void {
    // Step policy: set desired count to EXACTLY 1 when alarm fires.
    const scaleFromZero = new appscaling.CfnScalingPolicy(this, "ScaleFromZeroOnOneMsg", {
        policyName: `${this.queueName}-scale-from-zero`,
        policyType: "StepScaling",
        serviceNamespace: "ecs",
        scalableDimension: "ecs:service:DesiredCount",
        resourceId: ecsServiceResourceId,
        stepScalingPolicyConfiguration: {
            adjustmentType: "ExactCapacity",
            cooldown: 10,
            stepAdjustments: [
                {
                    metricIntervalLowerBound: 0,
                    scalingAdjustment: 1, // => desired=1
                },
            ],
        },
    });

    // Alarm: queue has >= 1 visible message (1-min resolution, 1/1 datapoint).
    new cloudwatch.CfnAlarm(this, "QueueHasOneVisible", {
        alarmName: `${this.queueName}-queue-has-one-visible`,
        comparisonOperator: "GreaterThanOrEqualToThreshold",
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        threshold: 1,
        metricName: "ApproximateNumberOfMessagesVisible",
        namespace: "AWS/SQS",
        period: 60,
        statistic: "Average",
        dimensions: [{name: "QueueName", value: queueName}],
        treatMissingData: "notBreaching",
        alarmActions: [scaleFromZero.ref],
    });
}
```

This ensures that our service scales up immediately when messages arrive, even if the service had scaled down to zero tasks previously.

### Auto-Scaling Behavior Visualization

The worker service uses a dual auto-scaling approach:

1. **Scale-From-Zero**: A CloudWatch alarm triggers when ≥1 message appears, setting workers to exactly 1
2. **Queue-Based Scaling**: As queue depth increases, additional workers deploy (up to 3) based on this formula:
   ```
   Required Workers = (Queue Depth × Processing Time) / Acceptable Latency
   Required Workers = (Queue Depth × 5m) / 25m
   ```
3. **Scale-Down**: When queue empties, workers scale down to zero after cooldown period

### Monitoring and Observability

To monitor the scaling behavior and overall performance of the worker, I've set up CloudWatch dashboards and alarms that track key metrics:

- **Queue Metrics:**
  - ApproximateNumberOfMessagesVisible (trigger for scaling)
  - ApproximateAgeOfOldestMessage (processing backlog)
  - NumberOfMessagesReceived (throughput)

- **ECS Service Metrics:**
  - CPUUtilization and MemoryUtilization
  - RunningTaskCount (scaling effectiveness)
  - ServiceEventMessages (deployment events)

- **Custom Dashboard:**
  - Combined view of queue depth vs. task count
  - Message processing rate and errors
  - DLQ message count for error monitoring

## AWS Secrets Manager Integration

To securely manage sensitive configuration, I integrated AWS Secrets Manager. An important discovery was that the secrets need specific tags to be accessible by the ECS task:

```
- copilot-application = <AppName>
- copilot-environment = <EnvName>
```

In the manifest.yml, I configured the service to access the secrets:

```yaml
secrets:
  SM_JSON:
    secretsmanager: <name of the secrets manager>
```

The worker code then reads the secrets and uses them as needed:

```typescript
console.log(process.env.SM_JSON);
```

The secrets are made available as a stringified JSON object in the `SM_JSON` environment variable, which the application can parse and use.

## API Gateway Integration with Custom Domain

The final piece was adding an API Gateway to allow external services to add messages to the SQS queue. This was done in two parts:

### 1. Creating the API Gateway

The API Gateway is attached to the service stack and will be deleted when you delete the service with `copilot svc delete`. I created this in the `createApiGatewayWithSqsIntegration` method:

```typescript
createApiGatewayWithSqsIntegration(params: {
    apiName: string;
    resourcePath: string;
    stage: string;
}): apigateway.RestApi {
    // Create a new API Gateway
    const api = new apigateway.RestApi(this, 'SqsApi', {
        restApiName: apiName,
        description: `API for sending messages to ${this.apiPath}`,
        // ... configuration details ...
    });

    // Create an SQS integration with proper IAM roles
    const apiGatewayRole = new iam.Role(this, 'ApiGatewaySqsRole', {
        assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com')
    });
    // ... role permissions ...

    const sqsIntegration = new apigateway.AwsIntegration({
        service: 'sqs',
        path: `${this.account}/${this.eventsQueue.attrQueueName}`,
        // ... integration configuration ...
    });

    // Add the POST method to the resource
    apiResource.addMethod('POST', sqsIntegration, {
        // ... method configuration ...
    });

    return api;
}
```

### 2. Linking to a Custom Domain

The custom domain linking is not part of the service stack and won't be removed when the service is deleted. It creates a route that matches the path `<appName>/<envName>/<serviceName>` with the next available priority number:

```typescript
async function createApiGatewayRouting(stack: TransformedStack, stage: string, domainName: string): Promise<void> {
    // Verify the custom domain exists
    try {
        const domainResponse = await apigwv2Client.send(new GetDomainNameCommand({DomainName: domainName}));
        // ... domain verification ...
    } catch (domainError) {
        // ... error handling ...
    }

    // Get existing routing rules to determine next priority
    const routingRulesResponse = await apigwv2Client.send(new ListRoutingRulesCommand({ DomainName: domainName }));
    const existingRules = routingRulesResponse.RoutingRules || [];
    
    // Check if our rule already exists
    const existingRule = existingRules.find(/* ... rule matching logic ... */);

    if (existingRule) {
        // Skip if rule already exists
        return;
    }

    // Determine next available priority
    const nextPriority = existingRules.reduce((acc, rule) => {
        return Math.max(acc, rule.Priority || 0);
    }, 0) + 1;
    
    // Create the routing rule
    const rule = {
        Actions: [{ 
            InvokeApi: { 
                ApiId: apiId,
                Stage: stage,
                StripBasePath: false,
            },
        }],
        Conditions: [{
            MatchBasePaths: {
                AnyOf: [`${stack.apiPath}`],
            }
        }],
        Priority: nextPriority,
        DomainName: domainName,
    };
    
    // Create the rule in API Gateway v2
    const createRuleResponse = await apigwv2Client.send(new CreateRoutingRuleCommand(rule));
}
```

## Conclusion

This project demonstrates how to build a production-ready SQS worker service using AWS Copilot CLI with advanced customizations through AWS CDK. The combination provides the ease of use from Copilot with the flexibility of CDK when needed.

The implementation includes all the essential features for a robust message processing system:
- Dead Letter Queue support for error handling
- Dynamic scaling to optimize resource usage
- Secrets management for secure configuration
- API Gateway integration for external access

By using Copilot as the foundation and extending it with custom CDK code, I've created a solution that's both easy to manage and powerful enough for production use.

## Two-Deploy Strategy for Complete Setup

One important lesson from this project is that **two deployments are required** for complete setup. This is due to dependencies between resources that only exist after the first deploy.

### First Deploy: Base Infrastructure

The first deployment creates:
- ECS cluster and service
- SQS queue and basic configuration
- API Gateway REST API

However, certain features will show warnings like:
```
No ECS service found, if this is the first deploy, ignore this warning, and deploy again
```

### Second Deploy: Complete Integration

The second deployment completes the setup with:
- CloudWatch alarm connected to the actual ECS service
- Auto-scaling policy that can scale from 0→1 when messages arrive
- API Gateway custom domain routing rules

### Verification After Second Deploy

After the second deploy, verify:
1. CloudWatch alarm exists for queue monitoring
2. API Gateway has routing rules for custom domain
3. ECS service auto-scaling is configured correctly

## Troubleshooting Common Issues

During development, I encountered several challenges that might be useful to know about:

1. **Permissions for Secrets Manager**: 
   - Issue: ECS tasks couldn't access secrets
   - Solution: Add required tags to secrets: `copilot-application` and `copilot-environment`
   
2. **API Gateway integration**: 
   - Issue: Messages not properly formatted for SQS
   - Solution: Configure proper request transformation template using `$util.urlEncode`
   
3. **Custom domain routing**: 
   - Issue: API Gateway endpoint not accessible via custom domain
   - Solution: Create routing rules with correct path pattern and priority
   
4. **Auto-scaling from zero**: 
   - Issue: Service wouldn't scale up when messages arrived in empty queue
   - Solution: Implement custom CloudWatch alarm trigger with the `addOneMessageScaleOut` function
   
5. **CDK override errors**:
   - Issue: TypeScript compilation errors in CDK code
   - Solution: Use `node_modules/.bin/cdk synth` to validate before deployment

6. **Environment differences**:
   - Issue: Code behaves differently in AWS vs local development environments
   - Solution: Use environment variables like `SQS_ENDPOINT` to abstract away infrastructure differences

## Cost Optimization

The auto-scaling configuration significantly helps with cost management by scaling to zero when no messages are present. Additional optimizations include:

1. **ARM-based containers**: Using ARM architecture (`linux/arm64`) reduces Fargate costs by ~30%
2. **Right-sized resources**: Set appropriate CPU (256 units) and memory (512 MiB) based on actual needs
3. **Zero-scale efficiency**: Workers shut down completely during idle periods with the custom scale-from-zero implementation
4. **FIFO queue deduplication**: Prevents duplicate message processing, reducing wasted compute time
5. **Cooldown periods**: Optimized cooldown times (60s in, 30s out) to prevent rapid scaling oscillation
6. **CloudWatch optimization**: Minimal metrics and right-sized alarms to reduce monitoring costs

You can further optimize by:
- Setting up budget alerts to catch unexpected cost increases
- Implementing message batching for more efficient processing
- Configuring retention periods for logs and queues based on actual needs
- Using Reserved Instances for predictable base workloads

## Setting up a Worker Service

Here's a complete step-by-step guide to setting up your own SQS worker service with Copilot:

### 1. Creating the worker service

```shell
# Set the service name
export SW_NAME=<serviceName>

# Initialize Copilot service
copilot svc init --name "$SW_NAME" -t "Worker Service" --dockerfile packages/worker/Dockerfile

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
    domainName: "<customDomain>",
}).catch(err => {
    process.stderr.write((err as Error).message + "\n");
});
```

Test your CDK override with:
```shell
node_modules/.bin/cdk synth --no-version-reporting;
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

# Environment variables
variables:
  SQS_ENDPOINT: https://sqs.${COPILOT_ENVIRONMENT_REGION}.amazonaws.com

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

### 6. Testing the Deployment

Test your API endpoint with:

```bash
# Set your endpoint URL
export API_URL="https://<myCustomDomain>/$COPILOT_APPLICATION_NAME/$COPILOT_ENVIRONMENT_NAME/$SW_NAME"

# Send a test message
curl -X POST "$API_URL?MessageGroupId=test-group" \
  -H "Content-Type: application/json" \
  -d '{"test":"message","timestamp":"'$(date -u +%Y-%m-%dT%H:%M:%SZ)'"}'

# Check worker logs
copilot svc logs -n "$SW_NAME" --follow
```

### 7. Local Testing with Localstack

For local development and testing without AWS dependencies:

```bash
# Start the Localstack environment
docker compose -f packages/worker/compose.yaml up

# In another terminal, send a test message
docker compose -f packages/worker/compose.yaml run send-msg-to-queue
```

The local compose file includes:
- A Localstack container providing SQS
- Configured with SQS_ENDPOINT set to point to Localstack
- Automatic creation of a FIFO queue
- A worker container connecting to the local queue

If you'd like to replicate this setup, here's a complete guide with all the necessary commands and configurations.
