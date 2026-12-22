#!/usr/bin/env node
import 'dotenv/config';
import { PriceStalkerApiClient } from './client/api.js';
import { buildClientConfig, createCli, CliOptions } from './cli/index.js';
import { runStdioServer } from './server.js';

function getClient(options: CliOptions) {
  return new PriceStalkerApiClient(buildClientConfig(options, process.env));
}

async function main() {
  const args = process.argv.slice(2);

  // If invoked with no arguments and stdin is not a TTY (i.e. spawned as sub-process by Claude/Cursor MCP host)
  // or explicitly with "mcp", start MCP server directly.
  if (args.length === 0 && !process.stdin.isTTY) {
    const client = getClient({});
    await runStdioServer(client);
    return;
  }

  const cli = createCli(getClient);
  await cli.parseAsync(process.argv);
}

main().catch((err: unknown) => {
  console.error('PriceStalker CLI Error:', err);
  process.exit(1);
});
