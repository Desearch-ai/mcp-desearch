import { handleMcpHttpRequest, requestWithPathname } from "../build/http.js";

// Public URL is /mcp/social (rewritten to this function): X and social network reads only.
async function fetch(request) {
    return handleMcpHttpRequest(requestWithPathname(request, "/mcp/social"));
}

export default { fetch };
export const GET = fetch;
export const POST = fetch;
export const DELETE = fetch;
export const OPTIONS = fetch;
