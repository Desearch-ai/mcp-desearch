import { createDesearchMcpServer as createServer } from "../../build/server.js";

// Ordinary-tool fixtures exercise their own downstream API and metering. The retention
// policy tests and HTTP/stdio transport tests also cover the real policy verifier.
export function createDesearchMcpServer(apiKey, client, people, companies, monitors, agents) {
    return createServer(apiKey, client, people, companies, monitors, agents, async () => ({ kind: "standard" }));
}
