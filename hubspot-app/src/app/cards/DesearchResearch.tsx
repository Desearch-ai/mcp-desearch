import React, { useState } from "react";
import {
  Alert,
  Button,
  Divider,
  EmptyState,
  Flex,
  Heading,
  Link,
  LoadingSpinner,
  Text,
  hubspot,
} from "@hubspot/ui-extensions";

// Must start with an entry of permittedUrls.fetch in app-hsmeta.json.
const BACKEND = "https://mcp-desearch-git-leva-t-2300-hubspot-oauth-desearch-b1971be3.vercel.app/hubspot";

interface WebItem {
  title: string;
  link: string;
  snippet: string;
}

interface XItem {
  text: string;
  url: string;
  author: string;
  createdAt: string;
}

interface CardResult {
  record: { type: string; label: string };
  query: { web: string; x: string };
  web: WebItem[];
  x: XItem[];
  errors: { web?: string; x?: string };
}

const SOURCE_ERRORS: Record<string, string> = {
  key_rejected: "Desearch rejected the saved API key.",
  no_balance: "The Desearch account has no balance left.",
  rate_limited: "Too many searches right now. Try again in a minute.",
  unavailable: "This source did not answer. Try again.",
};

hubspot.extend<"crm.record.tab">(({ context }) => <DesearchResearch context={context} />);

const DesearchResearch = ({ context }: { context: any }) => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CardResult | null>(null);

  const run = async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await hubspot.fetch(`${BACKEND}/card`, {
        method: "POST",
        timeout: 45000,
        body: {
          objectTypeId: context.crm.objectTypeId,
          objectId: String(context.crm.objectId),
        },
      });
      const body = await response.json();
      if (!response.ok) {
        setResult(null);
        setError(body?.message ?? "Desearch could not run this search. Try again.");
      } else {
        setResult(body as CardResult);
      }
    } catch {
      setError("Desearch could not be reached. Try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Flex direction="column" gap="small">
      <Text>
        Find the top web pages and recent X posts about this record. Each run uses your Desearch API key (one web
        search and one X search).
      </Text>
      <Flex direction="row" gap="small" align="center">
        <Button onClick={run} disabled={loading} variant="primary">
          {result ? "Run again" : "Run Desearch research"}
        </Button>
        {loading && <LoadingSpinner label="Searching" />}
      </Flex>
      {error && (
        <Alert title="Desearch" variant="warning">
          {error}
        </Alert>
      )}
      {result && <Results result={result} />}
    </Flex>
  );
};

const Results = ({ result }: { result: CardResult }) => (
  <Flex direction="column" gap="small">
    <Divider />
    <Heading>Web: {result.query.web}</Heading>
    {result.errors.web ? (
      <Text>{SOURCE_ERRORS[result.errors.web] ?? SOURCE_ERRORS.unavailable}</Text>
    ) : result.web.length === 0 ? (
      <EmptyState title="No web results" layout="horizontal" />
    ) : (
      result.web.map((item) => (
        <Flex key={item.link} direction="column">
          <Link href={item.link}>{item.title || item.link}</Link>
          <Text variant="microcopy">{item.snippet}</Text>
        </Flex>
      ))
    )}
    <Divider />
    <Heading>X: {result.query.x}</Heading>
    {result.errors.x ? (
      <Text>{SOURCE_ERRORS[result.errors.x] ?? SOURCE_ERRORS.unavailable}</Text>
    ) : result.x.length === 0 ? (
      <EmptyState title="No X posts" layout="horizontal" />
    ) : (
      result.x.map((item) => (
        <Flex key={item.url} direction="column">
          <Text>{item.text}</Text>
          <Link href={item.url}>
            {item.author || "View post"} {item.createdAt ? `· ${item.createdAt}` : ""}
          </Link>
        </Flex>
      ))
    )}
    <Text variant="microcopy">Results from Desearch (desearch.ai).</Text>
  </Flex>
);
