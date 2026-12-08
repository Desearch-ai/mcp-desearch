// Decide what the settings page tells the admin after a key request.
// Plain JS so the repo's node tests can run it (test/hubspot.test.mjs).

const SUPPORT = "If it keeps failing, contact support@desearch.ai.";

/** Outcome of DELETE /hubspot/settings/key. Success only on 2xx and keyConfigured === false. */
export function removeKeyResult(status, body) {
  if (status >= 200 && status < 300 && body && body.keyConfigured === false) {
    return {
      ok: true,
      variant: "success",
      text: "Key removed. The Desearch card stops working until a new key is saved.",
    };
  }
  return {
    ok: false,
    variant: "danger",
    text: `The key was not removed (HTTP ${status}). Try again. ${SUPPORT}`,
  };
}

/** Outcome of POST /hubspot/settings/key. Success only on 2xx and keyConfigured === true. */
export function saveKeyResult(status, body) {
  if (status >= 200 && status < 300 && body && body.keyConfigured === true) {
    return {
      ok: true,
      variant: "success",
      text: "Key saved. Open a Company or Contact record to use the Desearch card.",
    };
  }
  const message = body && typeof body.message === "string" ? body.message : null;
  return {
    ok: false,
    variant: "danger",
    text: message ?? `The key could not be saved (HTTP ${status}). ${SUPPORT}`,
  };
}
