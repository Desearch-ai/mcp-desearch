import { handleMcpHttpRequest, requestWithPathname } from "../build/http.js";

// Public URL is /mcp/x (rewritten to this function): everything /mcp has plus the X read tools.
async function fetch(request) {
    return handleMcpHttpRequest(requestWithPathname(request, "/mcp/x"));
}

export default { fetch };
export const GET = fetch;
export const POST = fetch;
export const DELETE = fetch;
export const OPTIONS = fetch;
