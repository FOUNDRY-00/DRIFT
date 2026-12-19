# DRIFT TypeScript SDK (`sdk/drift-sdk.ts`)

Zero-dependency first-party client for the DRIFT Platform API (`/api/v1`) compatible with Node.js 18+ and browsers.

## Usage

```ts
import { DriftClient, verifyDriftWebhookSignature } from "./drift-sdk.js";

const client = new DriftClient({
  baseUrl: "https://your-drift-host.example",
  token: process.env.DRIFT_API_TOKEN,
});

const me = await client.botMe();
const channels = await client.botListChannels("engineering");
await client.botSendMessage("engineering", channels.channels[0].id, {
  content: "Deployment completed.",
});
```

## Verifying Webhook Signatures

```ts
const valid = await verifyDriftWebhookSignature(
  process.env.DRIFT_WEBHOOK_SECRET!,
  req.headers["x-drift-signature"] as string,
  rawBody,
);
```

See `/api/v1/platform/openapi.json` for the machine-readable OpenAPI 3.1 contract.
