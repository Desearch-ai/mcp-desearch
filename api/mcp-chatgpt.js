import { handleMcpHttpRequest, requestWithPathname } from "../build/http.js";

// Public URL is /mcp/chatgpt (rewritten to this function): the ChatGPT app endpoint.
async function fetch(request) {
    return handleMcpHttpRequest(requestWithPathname(request, "/mcp/chatgpt"));
}

export default { fetch };
export const GET = fetch;
export const POST = fetch;
export const DELETE = fetch;
export const OPTIONS = fetch;
