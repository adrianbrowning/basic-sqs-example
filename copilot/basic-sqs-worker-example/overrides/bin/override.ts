#!/usr/bin/env node
import {createStack} from "../../../../packages/worker_service/override"

const domainName = process.env.CUSTOM_DOMAIN;

if(!domainName) {
    throw new Error("process.env.CUSTOM_DOMAIN is not defined.");
}

createStack({
    appName: process.env.COPILOT_APPLICATION_NAME || "",
    envName: process.env.COPILOT_ENVIRONMENT_NAME || "",
    stage: "prod",
    domainName,
}).catch(err => {
    console.error(err);
});
