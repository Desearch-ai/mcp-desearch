import { handleMcpHttpRequest } from "../build/http.js";

// `/ifttt/v1/:path*` is rewritten to `/api/ifttt?ifttt_path=:path*`.
// handleMcpHttpRequest reads the sub-path from that query parameter, and also
// serves `/ifttt/v1/...` directly when no rewrite runs.
async function fetch(request) {
    return handleMcpHttpRequest(request);
}

export default { fetch };
export const GET = fetch;
export const HEAD = fetch;
export const POST = fetch;
export const DELETE = fetch;
