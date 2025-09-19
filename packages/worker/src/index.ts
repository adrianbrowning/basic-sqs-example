/* src/worker.ts */
import type { Message } from "@aws-sdk/client-sqs";
import { SQSClient, ReceiveMessageCommand, DeleteMessageCommand, ChangeMessageVisibilityCommand } from "@aws-sdk/client-sqs";

// ---- Config (env) ----
const QUEUE_URL = process.env.COPILOT_QUEUE_URI ?? "";
const REGION = process.env.AWS_REGION;
const WAIT_TIME_SECONDS = envInt("WAIT_TIME_SECONDS", 20); // SQS max long-poll = 20s

const MAX_NUMBER_OF_MESSAGES = clamp(envInt("MAX_NUMBER_OF_MESSAGES", 10), 1, 10);
const VISIBILITY_TIMEOUT_SECONDS = envInt("VISIBILITY_TIMEOUT_SECONDS", 60);
const VISIBILITY_HEARTBEAT_SECONDS = envInt("VISIBILITY_HEARTBEAT_SECONDS", 20); // extend before timeout
const IDLE_BACKOFF_MS = envInt("IDLE_BACKOFF_MS", 1000);
if (!REGION) {

    console.error("AWS_REGION is required.");
    process.exit(1);
}
if (!QUEUE_URL) {

    console.error("QUEUE_URL is required.");
    process.exit(1);
}

const WEBHOOK_URL = JSON.parse(process.env.SM_JSON || "{}").WEBHOOK_URL;

if (!WEBHOOK_URL || typeof WEBHOOK_URL !== "string" || WEBHOOK_URL.trim() === "" ) {
    console.error("WEBHOOK_URL <string> is required.");
    process.exit(1);
}


const SQS_ENDPOINT = process.env.SQS_ENDPOINT;

const sqs = new SQSClient({
    endpoint: SQS_ENDPOINT,
    region: REGION });

let running = true;
process.on("SIGTERM", () => (running = false));
process.on("SIGINT", () => (running = false));

void (async function main(): Promise<void> {
    console.log("Worker started. Long-polling SQS…");

    while (running) {
        const messages = await receiveBatch();

        if (!messages || messages.length === 0) {
            await sleep(IDLE_BACKOFF_MS);
            continue;
        }

        // Process sequentially to keep sample obvious; switch to Promise.allSettled if you prefer concurrency.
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

    // Graceful shutdown window
    console.log("Shutting down…");
    // await sleep(SHUTDOWN_GRACE_MS);
    process.exit(0);
})();

// ------------------- functions (kept at bottom) -------------------

type ParsedMessageBody =
    | string
    | Record<string, unknown>
    | Array<unknown>
    | number
    | boolean
    | null;

function envInt(name: string, fallback: number): number {
    const raw = process.env[name];
    const n = raw ? Number(raw) : NaN;
    return Number.isFinite(n) ? n : fallback;
}

function clamp(n: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, n));
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseBody(msg: Message): ParsedMessageBody {
    const raw = msg.Body ?? "";
    try {
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}

async function receiveBatch(): Promise<Array<Message>> {
    const resp = await sqs.send(
        new ReceiveMessageCommand({
            QueueUrl: QUEUE_URL,
            MaxNumberOfMessages: MAX_NUMBER_OF_MESSAGES,
            WaitTimeSeconds: WAIT_TIME_SECONDS,
            VisibilityTimeout: VISIBILITY_TIMEOUT_SECONDS,
            MessageAttributeNames: ["All"],
            // AttributeNames: ["ApproximateReceiveCount"],
        })
    );
    return resp.Messages ?? [];
}


async function deleteMessage(receiptHandle: string): Promise<void> {
    try {
        await sqs.send(new DeleteMessageCommand({
            QueueUrl: QUEUE_URL,
            ReceiptHandle: receiptHandle
        }));
    } catch (err) {
        console.error(`Failed to delete message:`, err);
    }
}

function startVisibilityHeartbeat(msg: Message): () => Promise<void> {
    let stopped = false;
    let timer: NodeJS.Timeout | null = null;

    async function extend(): Promise<void> {
        if (stopped || !msg.ReceiptHandle) {
            return;
        }
        try {
            await sqs.send(
                new ChangeMessageVisibilityCommand({
                    QueueUrl: QUEUE_URL,
                    ReceiptHandle: msg.ReceiptHandle,
                    VisibilityTimeout: VISIBILITY_TIMEOUT_SECONDS,
                })
            );
        } catch (err) {
            console.error(`[message ${msg.MessageId}] heartbeat failed:`, err);
        }
    }

    timer = setInterval(() => {
        void extend();
    }, Math.max(1, (VISIBILITY_HEARTBEAT_SECONDS || 20)) * 1000);

    return async function stop(): Promise<void> {
        stopped = true;
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
    };
}

async function postToWebhookWithRetry(url: string, body: ParsedMessageBody): Promise<void> {
    // Node 18+ has global fetch in runtime images like node:18-alpine
    await fetch(url, {
        method: "POST",
        headers: {
            "content-type": "application/json",
        },
        body: JSON.stringify({ message: body }),
    });
}

