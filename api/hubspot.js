import { handleMcpHttpRequest } from "../build/http.js";

// `/hubspot/:path*` is rewritten to `/api/hubspot?hubspot_path=:path*`.
// hubspot/http.ts reads the route from that parameter and drops it again, so the
// URL HubSpot signed (signature v3) can be rebuilt exactly.
async function fetch(request) {
    return handleMcpHttpRequest(request);
}

export default { fetch };
export const GET = fetch;
export const HEAD = fetch;
export const POST = fetch;
export const DELETE = fetch;
