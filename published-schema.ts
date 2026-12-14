import { z } from "zod";

// These helpers keep the JSON Schema that tools/list publishes the same as it was on
// zod 3. Clients and directory listings read those schemas.

/**
 * A whole number: `type: "integer"` with only the bounds a field sets. zod 4's `.int()`
 * also publishes the safe-integer bounds (`minimum: -9007199254740991`,
 * `maximum: 9007199254740991`) on every field without its own.
 */
export function integer() {
    return z.number().refine(Number.isInteger, "Expected integer, received float").meta({ type: "integer" });
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An ID in 8-4-4-4-12 hex form, published as `format: "uuid"`. zod 4's `z.uuid()` also
 * publishes its regular expression as `pattern` and refuses IDs whose version or variant
 * digit is not an RFC 9562 one.
 */
export function uuid() {
    return z.stringFormat("uuid", (value) => UUID_SHAPE.test(value));
}

/**
 * String labels: an object with any keys and `value` values. zod 4 publishes a record's
 * key schema as `propertyNames`, which some MCP clients do not accept, so it is left out.
 */
export function labels(value: z.ZodString) {
    return z.record(z.string(), value).meta({ propertyNames: undefined });
}

/**
 * An object inside an argument, such as one contact of a list. It drops keys it does not
 * know and publishes `additionalProperties: false`; zod 4 leaves that keyword out.
 */
export function objectOf<T extends z.ZodRawShape>(shape: T) {
    return z.object(shape).meta({ additionalProperties: false });
}

/** An email address, published as `format: "email"` without zod 4's regular expression. */
export function emailAddress(maxLength: number) {
    return z.string().email().max(maxLength).meta({ pattern: undefined });
}

/**
 * A URL, checked and passed on exactly as given. zod 4's `z.url()` trims the value and
 * removes tabs and line breaks inside it before it applies `.max()`, so it sends a
 * different URL and accepts ones that are over the limit.
 */
export function webUrl(maxLength: number) {
    return z
        .stringFormat("uri", (value) => URL.canParse(value), {
            // Only the format check: a URL over the limit keeps the message about its length.
            error: (issue) => (issue.code === "invalid_format" ? "Invalid url" : undefined),
        })
        .max(maxLength);
}
