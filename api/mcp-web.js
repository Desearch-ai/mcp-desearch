import { handleMcpHttpRequest, requestWithPathname } from "../build/http.js";

// Public URL is /mcp/web (rewritten to this function): the web-only endpoint for connector directories.
async function fetch(request) {
    return handleMcpHttpRequest(requestWithPathname(request, "/mcp/web"));
}

export default { fetch };
export const GET = fetch;
export const POST = fetch;
export const DELETE = fetch;
export const OPTIONS = fetch;
