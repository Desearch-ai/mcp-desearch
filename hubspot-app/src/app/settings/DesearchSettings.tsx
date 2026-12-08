import React, { useEffect, useState } from "react";
import { Alert, Button, Flex, Input, Link, LoadingSpinner, Text, hubspot } from "@hubspot/ui-extensions";
import { removeKeyResult, saveKeyResult } from "./keyResult.mjs";

// Must start with an entry of permittedUrls.fetch in app-hsmeta.json.
const BACKEND = "https://mcp-desearch-git-leva-t-2300-hubspot-oauth-desearch-b1971be3.vercel.app/hubspot";

interface Status {
  installed: boolean;
  keyConfigured: boolean;
  keySavedAt: string | null;
}

hubspot.extend<"settings">(() => <DesearchSettings />);

const DesearchSettings = () => {
  const [status, setStatus] = useState<Status | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ variant: "success" | "danger"; text: string } | null>(null);

  const load = async () => {
    try {
      const response = await hubspot.fetch(`${BACKEND}/settings`, { method: "GET" });
      if (!response.ok) {
        setStatus(null);
        setMessage({
          variant: "danger",
          text: `Desearch could not check this account (HTTP ${response.status}). Reload the page; if it persists, contact support@desearch.ai.`,
        });
        return;
      }
      setStatus((await response.json()) as Status);
    } catch {
      setMessage({ variant: "danger", text: "Desearch could not be reached. Reload the page to try again." });
    }
  };

  useEffect(() => {
    load();
  }, []);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await hubspot.fetch(`${BACKEND}/settings/key`, { method: "POST", body: { apiKey } });
      const body = await response.json().catch(() => null);
      const result = saveKeyResult(response.status, body);
      if (result.ok) {
        setApiKey("");
        await load();
      }
      setMessage({ variant: result.variant, text: result.text });
    } catch {
      setMessage({ variant: "danger", text: "Desearch could not be reached. Try again." });
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await hubspot.fetch(`${BACKEND}/settings/key`, { method: "DELETE" });
      const body = await response.json().catch(() => null);
      const result = removeKeyResult(response.status, body);
      // Reload either way so the page shows the stored state, then report this request's outcome.
      await load();
      setMessage({ variant: result.variant, text: result.text });
    } catch {
      setMessage({ variant: "danger", text: "Desearch could not be reached. The key was not removed. Try again." });
    } finally {
      setBusy(false);
    }
  };

  if (!status && !message) {
    return <LoadingSpinner label="Loading" />;
  }

  return (
    <Flex direction="column" gap="medium">
      <Text>
        The Desearch card runs web and X searches with your own Desearch API key. Create a key in the{" "}
        <Link href="https://console.desearch.ai">Desearch console</Link> and paste it below. The key is checked, stored
        encrypted for this HubSpot account only, and never shown again.
      </Text>
      {status && !status.installed && (
        <Alert title="Reinstall needed" variant="warning">
          Desearch has no connection for this HubSpot account. Install the app again, then save your key.
        </Alert>
      )}
      {status?.keyConfigured && (
        <Text>
          A key is saved{status.keySavedAt ? ` (since ${status.keySavedAt.slice(0, 10)})` : ""}. Paste a new key to
          replace it.
        </Text>
      )}
      <Input
        type="password"
        name="desearchApiKey"
        label="Desearch API key"
        placeholder="dsr_..."
        value={apiKey}
        onInput={(value: string) => setApiKey(value)}
        onChange={(value: string) => setApiKey(value)}
      />
      <Flex direction="row" gap="small">
        <Button variant="primary" onClick={save} disabled={busy || !apiKey.trim() || !status?.installed}>
          Save key
        </Button>
        {status?.keyConfigured && (
          <Button variant="destructive" onClick={remove} disabled={busy}>
            Remove key
          </Button>
        )}
      </Flex>
      {message && (
        <Alert title="Desearch" variant={message.variant}>
          {message.text}
        </Alert>
      )}
      <Text variant="microcopy">Questions: support@desearch.ai</Text>
    </Flex>
  );
};
