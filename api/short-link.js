import { handleMcpHttpRequest } from "../build/http.js";

// `vercel.json` rewrites /l/:code here with the code as a query parameter;
// the router reads it from there (see SHORT_LINK_REWRITE in oauth/http.ts).
async function fetch(request) {
    return handleMcpHttpRequest(request);
}

export default { fetch };
export const GET = fetch;
