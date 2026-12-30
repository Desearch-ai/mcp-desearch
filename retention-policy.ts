import { fetch } from "undici";
import { invalidateKeyScope } from "./oauth/validate-key.js";
import { DESEARCH_API_BASE_URL } from "./desearch-api.js";

export type RetentionPolicy =
    | { kind: "standard" }
    | {
          kind: "zero-retention";
          indexSearch: boolean;
          allowedTools?: readonly string[];
          summaryAllowed?: boolean;
      }
    | { kind: "invalid" }
    | { kind: "unavailable" };

export type VerifyRetentionPolicy = (apiKey: string) => Promise<RetentionPolicy>;

export function hasNoStoreCacheControl(headers: { get(name: string): string | null }): boolean {
    return headers.get("cache-control")?.split(",")
        .some((value) => value.trim().toLowerCase() === "no-store") ?? false;
}

export function parseRetentionPolicy(policy: unknown): RetentionPolicy {
    if (
        typeof policy !== "object" || policy === null || Array.isArray(policy) ||
        !("policy_version" in policy) || policy.policy_version !== 1 ||
        !("zero_retention" in policy) || typeof policy.zero_retention !== "boolean" ||
        !("index_search" in policy) || typeof policy.index_search !== "boolean" ||
        (!policy.zero_retention && policy.index_search)
    ) {
        return { kind: "unavailable" };
    }
    const record = policy as Record<string, unknown>;
    let allowedTools: readonly string[] | undefined;
    if ("allowed_tools" in record && record.allowed_tools !== undefined) {
        if (
            !Array.isArray(record.allowed_tools) ||
            !record.allowed_tools.every((item) => typeof item === "string" && item.length > 0 && item.trim() === item)
        ) {
            return { kind: "unavailable" };
        }
        allowedTools = record.allowed_tools;
    }
    let summaryAllowed = false;
    if ("summary_allowed" in record && record.summary_allowed !== undefined) {
        if (typeof record.summary_allowed !== "boolean") {
            return { kind: "unavailable" };
        }
        summaryAllowed = record.summary_allowed;
    }
    if (!policy.zero_retention) {
        return { kind: "standard" };
    }
    return {
        kind: "zero-retention",
        indexSearch: policy.index_search,
        ...(allowedTools !== undefined ? { allowedTools } : {}),
        summaryAllowed,
    };
}

/** Re-read the API writer's policy per tool invocation. Do not fall back to an earlier answer. */
export async function verifyRetentionPolicy(apiKey: string): Promise<RetentionPolicy> {
    try {
        const response = await fetch(`${DESEARCH_API_BASE_URL}/desearch/auth/retention-policy`, {
            method: "GET",
            headers: { Authorization: apiKey, "Cache-Control": "no-store" },
            cache: "no-store",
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
        if (!hasNoStoreCacheControl(response.headers)) {
            await response.body?.cancel();
            return { kind: "unavailable" };
        }
        const policy: unknown = await response.json();
        return parseRetentionPolicy(policy);
    } catch {
        return { kind: "unavailable" };
    }
}
