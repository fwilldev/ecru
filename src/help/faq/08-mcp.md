# Using Ecru from Claude, Cursor and co. (MCP server)

Ecru can run a Model Context Protocol server, so AI apps on this computer can generate, search the library, use characters and check costs. Turn it on in Settings › Integrations › MCP server (off by default).

"Connect an agent or client" copies one prompt with the access token: send it to your AI agent or MCP client and it sets up the connection itself. Generations from an AI app follow the same budgets and price checks as the Composer; you can also ask Ecru to confirm each paid generation. Results appear in Studio and Library like any other job. See `docs/mcp-server.md` in the repository for details.
