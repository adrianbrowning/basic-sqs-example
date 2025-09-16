import * as cdk from 'aws-cdk-lib';
import * as path from 'node:path';
import { aws_sqs as sqs, aws_applicationautoscaling as appscaling, aws_apigateway as apigateway, aws_iam as iam } from 'aws-cdk-lib';
import { aws_cloudwatch as cloudwatch } from "aws-cdk-lib";
import * as fs from "node:fs";
import {error} from "./logger";

interface TransformedStackProps extends cdk.StackProps {
    readonly appName: string;
    readonly envName: string;
    readonly stage: string;
}

export class TransformedStack extends cdk.Stack {
    public readonly template: cdk.cloudformation_include.CfnInclude;
    public readonly appName: string;
    public readonly envName: string;
    public readonly serviceName: string;
    public readonly eventsQueue:sqs.CfnQueue;
    public apiGateway: apigateway.RestApi;
    public apiPath: string;
    public queueName: string;

    constructor (scope: cdk.App, id: string, props: TransformedStackProps) {
        super(scope, id, props);

        this.template = new cdk.cloudformation_include.CfnInclude(this, 'Template', {
            templateFile: path.join('.build', 'in.yml'),
        });
        this.appName = props.appName;
        this.envName = props.envName;

        const manifest = fs.readFileSync(path.join('..', 'manifest.yml'), {encoding: 'utf-8'});
        const serviceName = manifest.match(/^name:\s*(.*?)$/m)?.[1];

        if (!serviceName) {
            throw new Error("Service name not found in manifest.yml");
        }
        this.serviceName = serviceName;
        this.queueName = `${this.appName}-${this.envName}-${this.serviceName}`;

        // Modify the EventsQueue
        this.eventsQueue = this.transformEventsQueue();

        // Export the properties that will be needed by the override.ts script
        this.apiPath = `${this.appName}/${this.envName}/${this.serviceName}`;

        // // Create a new API Gateway with SQS integration
        // // This will be connected to the custom domain via the override.ts async function
        this.apiGateway = this.createApiGatewayWithSqsIntegration({
            apiName: `${this.apiPath}-api`,
            resourcePath: `/${this.apiPath}`,
            stage: props.stage,
        });

    }
    public addOneMessageScaleOut(params: { queueName: string; ecsServiceResourceId: string }): void {
            const {queueName, ecsServiceResourceId} = params;

            // Step policy: set desired count to EXACTLY 1 when alarm fires.
            const scaleFromZero = new appscaling.CfnScalingPolicy(this, "ScaleFromZeroOnOneMsg", {
                policyName: `${this.queueName}-scale-from-zero`,
                policyType: "StepScaling",
                serviceNamespace: "ecs",
                scalableDimension: "ecs:service:DesiredCount",
                resourceId: ecsServiceResourceId, // "service/<cluster>/<service>"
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
                alarmActions: [scaleFromZero.ref], // Ref returns the policy ARN
            });

    }

    transformEventsQueue() {
        const eventsQueue = this.template.getResource("EventsQueue") as sqs.CfnQueue;

        // Create a Dead Letter Queue (DLQ)
        const deadLetterQueue = new sqs.Queue(this, 'EventsDLQ', {
            queueName: `${this.queueName}-EventsDLQ.fifo`,
            fifo: true,
            encryption: sqs.QueueEncryption.KMS_MANAGED, // Optional: KMS encryption for the DLQ
        });

        // Modify the existing EventsQueue to enable FIFO and associate the DLQ
        eventsQueue.fifoQueue = true; // Mark the queue as FIFO
        eventsQueue.contentBasedDeduplication = true; // Optional: Enable content-based deduplication

        // Add the Dead Letter Queue (DLQ) configuration
        eventsQueue.redrivePolicy = {
            maxReceiveCount: 3, // Messages are sent to DLQ after 3 failed receive attempts
            deadLetterTargetArn: deadLetterQueue.queueArn,
        };

        // Optional: Output the ARN of the queues
        new cdk.CfnOutput(this, 'EventsQueueArn', {
            value: eventsQueue.attrArn,
        });

        new cdk.CfnOutput(this, 'EventsDLQArn', {
            value: deadLetterQueue.queueArn,
        });

        return eventsQueue;
    }

    createApiGatewayWithSqsIntegration(params: {
        apiName: string;
        resourcePath: string;
        stage: string;
    }): apigateway.RestApi {
        const {
            apiName,
            resourcePath,
            stage,
        } = params;

        // Step 1: Create a new API Gateway
        const api = new apigateway.RestApi(this, 'SqsApi', {
            restApiName: apiName,
            description: `API for sending messages to ${this.apiPath}`,
            deployOptions: {
                stageName: stage,
                // Optional logging configuration
                loggingLevel: apigateway.MethodLoggingLevel.INFO,
                dataTraceEnabled: true,
                metricsEnabled: true
            },
            // Enable CORS if needed
            defaultCorsPreflightOptions: {
                allowOrigins: apigateway.Cors.ALL_ORIGINS,
                allowMethods: apigateway.Cors.ALL_METHODS
            }
        });


        // Step 2: Create an SQS integration
        // Create the IAM role for API Gateway to send messages to SQS
        const apiGatewayRole = new iam.Role(this, 'ApiGatewaySqsRole', {
            assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com')
        });

        // Add permissions to send messages to SQS
        apiGatewayRole.addToPolicy(new iam.PolicyStatement({
            actions: ['sqs:SendMessage'],
            resources: [this.eventsQueue.attrArn]
        }));

        // Add permissions to use KMS key for encryption when sending messages
        apiGatewayRole.addToPolicy(new iam.PolicyStatement({
            actions: [
                'kms:GenerateDataKey*',
                'kms:Decrypt'
            ],
            resources: ['*'],  // This will be restricted by the condition below
            conditions: {
                'StringEquals': {
                    'kms:ViaService': `sqs.${this.region}.amazonaws.com`
                }
            }
        }));
        // Create the integration
        const sqsIntegration = new apigateway.AwsIntegration({
            service: 'sqs',
            path: `${this.account}/${this.eventsQueue.attrQueueName}`,
            integrationHttpMethod: 'POST',
            options: {
                credentialsRole: apiGatewayRole,
                requestParameters: {
                    'integration.request.header.Content-Type': "'application/x-www-form-urlencoded'"
                },
                requestTemplates: {
                    'application/json': 'Action=SendMessage&MessageBody=$util.urlEncode($input.body)&MessageGroupId=$util.urlEncode($input.params("MessageGroupId"))',
                },
                integrationResponses: [
                    {
                        statusCode: '200',
                        responseTemplates: {
                            'application/json': '{"message": "Message sent to SQS successfully"}'
                        }
                    },
                    {
                        selectionPattern: '4\\d{2}',
                        statusCode: '400',
                        responseTemplates: {
                            'application/json': '{"message": "Error sending message to SQS"}'
                        }
                    },
                    {
                        selectionPattern: '5\\d{2}',
                        statusCode: '500',
                        responseTemplates: {
                            'application/json': '{"message": "Server error when sending message to SQS"}'
                        }
                    }
                ]
            }
        });
        // Step 3: Create the resource and method

        if (resourcePath === '/') {
            error("Root resource path is not allowed");
            throw new Error("Root resource path is not allowed");
        }

        // Strip leading slash if present and split path into segments
        const pathParts = resourcePath.replace(/^\//, '').split('/');

        // Create resource path
        let apiResource = api.root;
        for (const part of pathParts) {
            apiResource = apiResource.resourceForPath(part);
        }


        // Add the POST method to the resource
        apiResource.addMethod('POST', sqsIntegration, {
            methodResponses: [
                {
                    statusCode: '200',
                    responseModels: {
                        'application/json': apigateway.Model.EMPTY_MODEL
                    }
                },
                {
                    statusCode: '400',
                    responseModels: {
                        'application/json': apigateway.Model.ERROR_MODEL
                    }
                },
                {
                    statusCode: '500',
                    responseModels: {
                        'application/json': apigateway.Model.ERROR_MODEL
                    }
                }
            ]
        });
        return api;
    }

    // Custom domain integration has been removed as it's not compatible with Copilot
}

