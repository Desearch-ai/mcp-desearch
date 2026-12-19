import { handleMcpHttpRequest, requestWithPathname } from "../build/http.js";

// Public URL is /mcp/full (rewritten to this function): everything /mcp has plus X, social, Monitors, balance and web-search.
async function fetch(request) {
    return handleMcpHttpRequest(requestWithPathname(request, "/mcp/full"));
}

export default { fetch };
export const GET = fetch;
export const POST = fetch;
export const DELETE = fetch;
export const OPTIONS = fetch;
