import { fetch } from "undici";
import { invalidateKeyScope } from "./oauth/validate-key.js";
import { DESEARCH_API_BASE_URL } from "./desearch-api.js";

export type RetentionPolicy =
    | { kind: "standard" }
    | { kind: "zero-retention"; indexSearch: boolean }
    | { kind: "invalid" }
    | { kind: "unavailable" };

export type VerifyRetentionPolicy = (apiKey: string) => Promise<RetentionPolicy>;

/** Re-read the API writer's policy per tool invocation. Do not fall back to an earlier answer. */
export async function verifyRetentionPolicy(apiKey: string): Promise<RetentionPolicy> {
    try {
        const response = await fetch(`${DESEARCH_API_BASE_URL}/desearch/auth/retention-policy`, {
            method: "GET",
            headers: { Authorization: apiKey, "Cache-Control": "no-store" },
            redirect: "error",
            signal: AbortSignal.timeout(5_000),
        });
        if (response.status !== 200) {
            await response.body?.cancel();
            if (response.status === 401) {
                invalidateKeyScope(apiKey);
                return { kind: "invalid" };
            }
            // Older API releases have no policy authority and cannot use private key modes.
            return {
                kind: response.status === 404 && process.env.RETENTION_AUTHORITY_REQUIRED !== "1"
                    ? "standard"
                    : "unavailable",
            };
        }
        const noStore = response.headers.get("cache-control")?.split(",")
            .some((value) => value.trim().toLowerCase() === "no-store");
        if (!noStore) {
            await response.body?.cancel();
            return { kind: "unavailable" };
        }
        const policy: unknown = await response.json();
        if (
            typeof policy !== "object" || policy === null ||
            !("policy_version" in policy) || policy.policy_version !== 1 ||
            !("zero_retention" in policy) || typeof policy.zero_retention !== "boolean" ||
            !("index_search" in policy) || typeof policy.index_search !== "boolean" ||
            (!policy.zero_retention && policy.index_search)
        ) {
            return { kind: "unavailable" };
        }
        return policy.zero_retention
            ? { kind: "zero-retention", indexSearch: policy.index_search }
            : { kind: "standard" };
    } catch {
        return { kind: "unavailable" };
    }
}
