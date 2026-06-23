# @slideck/mcp-server

MCP server that proxies tool calls from Claude Desktop (and other MCP clients) to the Slideck HTTP bridge running locally on port 37842.

## Build

```bash
cd packages/mcp-server
bun install
bun run build
```

This compiles `src/index.ts` to `dist/index.js`.

## Claude Desktop Configuration

Add to your `claude_desktop_config.json` under `mcpServers`:

```json
{
  "mcpServers": {
    "slideck": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp-server/dist/index.js"]
    }
  }
}
```

Slideck must be running for tool calls to succeed. The server will start but requests will fail until the app is open.

## Environment Variables

- `SLIDECK_API_URL` - Override the default bridge URL (`http://localhost:37842`). Useful if Slideck is configured to use a non-default port.

Example:

```json
{
  "mcpServers": {
    "slideck": {
      "command": "node",
      "args": ["/path/to/dist/index.js"],
      "env": {
        "SLIDECK_API_URL": "http://localhost:9000"
      }
    }
  }
}
```
