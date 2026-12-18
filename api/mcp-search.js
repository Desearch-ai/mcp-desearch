import { handleMcpHttpRequest, requestWithPathname } from "../build/http.js";

// Public URL is /mcp/search (rewritten to this function): the store endpoint: Web Search, Extract, People Search and Company Search without Agents.
async function fetch(request) {
    return handleMcpHttpRequest(requestWithPathname(request, "/mcp/search"));
}

export default { fetch };
export const GET = fetch;
export const POST = fetch;
export const DELETE = fetch;
export const OPTIONS = fetch;
