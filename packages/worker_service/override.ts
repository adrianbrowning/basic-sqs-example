#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import {TransformedStack} from './stack';
import {ECSClient, ListClustersCommand, ListServicesCommand} from "@aws-sdk/client-ecs";

import {
    APIGatewayClient,
    GetRestApisCommand,
} from "@aws-sdk/client-api-gateway";

import {
    ApiGatewayV2Client,
    GetDomainNameCommand,
    ListRoutingRulesCommand,
    CreateRoutingRuleCommand,
} from "@aws-sdk/client-apigatewayv2";
import {clearLog, error, log, warn} from "./logger";



export async function createStack({appName, envName, stage, domainName}: {appName: string, envName: string, stage: string, domainName: string;}) {
    clearLog();

    const app = new cdk.App();
    const stack = new TransformedStack(app, 'Stack', {
        appName,
        envName,
        stage,
    });

// Run both async operations in parallel
    await Promise.all([
        listClustersAndServices(stack),
        createApiGatewayRouting(stack, stage, domainName),
    ])
        .then(([ecsResult]) => {
            if (ecsResult === null) {
                warn('No ECS service found, if this is the first deploy, ignore this warning, and deploy again');
                return;
            }
            stack.addOneMessageScaleOut({
                queueName: stack.eventsQueue.attrQueueName,
                ecsServiceResourceId: ecsResult.serviceArn, // exact ECS names
            });
        })
        .catch(err => {
            error(`Error during deployment: ${(err as Error).message}`);
        })
    return stack;
}



async function listClustersAndServices(stack: TransformedStack): Promise<null | { clusterArn: string; serviceArn: string; }> {
    const ecs = new ECSClient({region: process.env.CDK_DEFAULT_REGION});

    // 1. List clusters
    const {clusterArns} = await ecs.send(new ListClustersCommand({}));

    if (!clusterArns || clusterArns.length === 0) {
        error("No clusters found");
        return null;
    }

    for (const clusterArn of clusterArns) {
        if (!clusterArn.includes(`${stack.appName}-${stack.envName}-Cluster`)) continue;

        log(`Cluster: ${clusterArn}`);

        // 2. List services in each cluster
        const {serviceArns} = await ecs.send(new ListServicesCommand({cluster: clusterArn}));

        if (!serviceArns || serviceArns.length === 0) {
            error("  No services");
            return null;
        }

        const service = serviceArns.find(arn => arn.includes(`${stack.appName}-${stack.envName}-${stack.serviceName}-Service`));
        if (!service) return null;

        const result = {
            clusterArn: clusterArn.match(/.*:(cluster\/.*)/)?.[1],
            serviceArn: service.match(/.*:(service\/.*)/)?.[1],
        };
        if (result.clusterArn && result.serviceArn) {
            return result as {
                clusterArn: string;
                serviceArn: string;
            }
        }
        return null;
    }

    return null;
}

async function createApiGatewayRouting(stack: TransformedStack, stage: string, domainName: string): Promise<void> {
    // We'll create the entire API Gateway and routing rule in this function
    if (!stack.apiPath) throw new Error('API path not found');

    const apigatewayClient = new APIGatewayClient({region: process.env.CDK_DEFAULT_REGION});
    const apigwv2Client = new ApiGatewayV2Client({region: process.env.CDK_DEFAULT_REGION});

    try {
        // Step 1: Verify the custom domain exists using APIGatewayV2
        try {
            const domainResponse = await apigwv2Client.send(new GetDomainNameCommand({DomainName: domainName}));
            log(`Custom domain ${domainName} found.`);
            log("Domain response => " + JSON.stringify(domainResponse, null, 2));
        } catch (domainError) {
            error('Custom domain not found');
            throw new Error('Custom domain not found');
        }
        //
        //     // Step 2: Create a new REST API or find existing one
        //     let apiId: string | undefined;
        //
        const APIs = await apigatewayClient.send(new GetRestApisCommand({}));
        log("APIs => " + JSON.stringify(APIs, null, 2));
        const apis = APIs.items;
        log("api items => " + JSON.stringify(apis, null, 2));
        const ourApi = apis?.find(api => api.name === `${stack.apiPath}-api`);
        log("ourAPI => " + JSON.stringify(ourApi, null, 2));

        // if we have an existing api, we don't need to create a new one
        if (!ourApi || !ourApi.id) {
            warn("No existing API found, need to run deploy.");
            return;
        }

        let apiId =  ourApi.id;


        // Step 3: Get the existing routing rules to determine the next available priority
        const routingRulesResponse = await apigwv2Client.send(new ListRoutingRulesCommand({ DomainName: domainName }));

        log("Routing rules response => " + JSON.stringify(routingRulesResponse, null, 2));
        const existingRules = routingRulesResponse.RoutingRules || [];

        // Step 4: Check if our routing rule already exists
        const existingRule = existingRules.find(rule => {
            // Check if rule matches our API and path
            if (!rule.Actions?.find(action => action.InvokeApi?.ApiId === apiId)) return false;

            // Check if the rule matches our path pattern
            const matchConditions = rule.Conditions || [];
            return matchConditions.some(condition =>
                condition.MatchBasePaths &&
                condition.MatchBasePaths.AnyOf &&
                condition.MatchBasePaths.AnyOf.includes(stack.apiPath)
            );
        });

        if (existingRule) {
            log(`Routing rule for ${stack.apiPath} already exists. Skipping creation.`);
            return;
        }

        // Step 5: Determine the next available priority
        const nextPriority = existingRules.reduce((acc, rule) => {
            return Math.max(acc, rule.Priority || 0);
        }, 0) + 1;
        log(`Using priority: ${nextPriority}`);

        // Step 6: Create the routing rule
        try {
            const rule = {
                Actions: [ // __listOfRoutingRuleAction // required
                    { // RoutingRuleAction
                        InvokeApi: { // RoutingRuleActionInvokeApi
                            ApiId: apiId, // required
                            Stage: stage, // required
                            StripBasePath: false,
                        },
                    },
                ],
                Conditions: [ // __listOfRoutingRuleCondition // required
                    { // RoutingRuleCondition
                        MatchBasePaths: { // RoutingRuleMatchBasePaths
                            AnyOf: [ // __listOfSelectionKey // required
                                `${stack.apiPath}`,
                            ],
                        }
                    },
                ],
                Priority: nextPriority,
                DomainName: domainName,
            };
            log(`RoutingRule => ${JSON.stringify(rule, null, 2)}`);
            const createRuleResponse = await apigwv2Client.send(new CreateRoutingRuleCommand(rule));

            log("Create rule response => " + JSON.stringify(createRuleResponse, null, 2));
            log(`Successfully created routing rule for ${stack.apiPath} with priority ${nextPriority}`);


        } catch (ruleError) {
            error(`Create routing rule error: ${JSON.stringify(ruleError, null, 2)}`);
            error(`Failed to create routing rule: ${(ruleError as Error).message}`);
            throw ruleError; // Re-throw to be caught by the outer catch
        }

    } catch (err) {

        error(`API Gateway routing error: ${JSON.stringify(err, null, 2)}`);
        error(`Error setting up API Gateway routing: => ${(err as Error).message}`);

    }
}

