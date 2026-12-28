/**
 * End-to-end check against a running server.
 *
 * Typecheck and bundle prove the code compiles; they say nothing about whether the
 * MCP surface answers. This drives the official client over Streamable HTTP and
 * asserts the guarantees the server exists for: quoting every party, and returning
 * nothing at all when the corpus documents nothing.
 *
 * Every check runs once per protocol era. The handler serves 2025 clients and
 * stateless 2026-07-28 clients through separate code paths, so one passing says
 * nothing about the other.
 *
 * Usage: npm run smoke [base-url]
 */
import {
  Client,
  StreamableHTTPClientTransport,
  type VersionNegotiationMode,
} from "@modelcontextprotocol/client";
import { PARTY_LIST } from "../src/domain/parties.js";

const BASE_URL = process.argv[2] ?? "http://localhost:8787";
const ENDPOINT = new URL("/mcp", BASE_URL);

const ERAS: Array<{ label: string; mode: VersionNegotiationMode }> = [
  { label: "2025 clients", mode: "legacy" },
  { label: "2026-07-28 clients", mode: { pin: "2026-07-28" } },
];

const EXPECTED_TOOLS = [
  "search_documents",
  "get_passage",
  "compare_parties",
  "list_parties",
  "list_sources",
];

const failures: string[] = [];

function check(label: string, condition: boolean, detail = ""): void {
  if (condition) {
    console.log(`  ok   ${label}`);
    return;
  }
  console.log(`  FAIL ${label}${detail ? ` (${detail})` : ""}`);
  failures.push(label);
}

/** Tool results are JSON encoded inside a text content block. */
async function callTool(client: Client, name: string, args: Record<string, unknown>) {
  const { content } = await client.callTool({ name, arguments: args });
  const [block] = content;
  if (block?.type !== "text") throw new Error(`${name}: expected a text block`);
  return JSON.parse(block.text);
}

async function checkSurface(mode: VersionNegotiationMode): Promise<void> {
  const client = new Client(
    { name: "civis-smoke", version: "1.0.0" },
    { versionNegotiation: { mode } },
  );
  await client.connect(new StreamableHTTPClientTransport(ENDPOINT));

  const capabilities = Object.keys(client.getServerCapabilities() ?? {});
  check(
    "server advertises tools, resources and prompts",
    ["tools", "resources", "prompts"].every((key) => capabilities.includes(key)),
    capabilities.join(", "),
  );

  const toolNames = (await client.listTools()).tools.map((tool) => tool.name);
  check(
    "every tool is registered",
    EXPECTED_TOOLS.every((name) => toolNames.includes(name)),
    toolNames.join(", "),
  );

  const { prompts } = await client.listPrompts();
  check("prompts are registered", prompts.length === 3, `${prompts.length}`);

  const { resources } = await client.listResources();
  check("resources are registered", resources.length >= 7, `${resources.length}`);

  // The core guarantee: a comparison quotes every party from a real source.
  const { comparison } = await callTool(client, "compare_parties", {
    topic: "retraites",
    passagesPerParty: 1,
  });
  check(
    "comparison covers every party",
    comparison.length === PARTY_LIST.length,
    `${comparison.length}`,
  );
  for (const entry of comparison) {
    const passage = entry.passages[0];
    check(
      `  ${entry.partyId} is quoted with its source`,
      Boolean(passage?.quote?.length > 40 && passage?.sourceUrl?.startsWith("https://")),
      entry.evidenceLevel,
    );
  }

  const search = await callTool(client, "search_documents", {
    query: "âge de départ à la retraite",
  });
  check("search returns sourced passages", search.resultCount > 0, `${search.resultCount}`);

  // The other core guarantee: silence rather than a plausible-looking non-answer.
  const absent = await callTool(client, "search_documents", {
    query: "réglementation des cryptomonnaies et de la blockchain",
  });
  check(
    "a query outside the corpus returns nothing",
    absent.resultCount === 0 && typeof absent.notFound === "string",
    `${absent.resultCount} results`,
  );

  const passage = await callTool(client, "get_passage", { chunkId: search.results[0].chunkId });
  check(
    "a passage can be re-read with its context",
    passage.passage.quote === search.results[0].quote && passage.context.length > 0,
    `${passage.context.length} neighbours`,
  );

  await client.close();
}

const health = await fetch(`${BASE_URL}/health`);
check("health endpoint answers", health.ok, `HTTP ${health.status}`);

for (const { label, mode } of ERAS) {
  console.log(`\n${label}`);
  await checkSurface(mode);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll smoke checks passed.");
