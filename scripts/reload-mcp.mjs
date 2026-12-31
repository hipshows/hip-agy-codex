const addr = process.env.ANTIGRAVITY_LS_ADDRESS || "localhost:5387";
const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN || "";

const res = await fetch(`http://${addr}/exa.language_server_pb.LanguageServerService/RefreshMcpServers`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    ...(csrf ? { "x-codeium-csrf-token": csrf } : {}),
  },
  body: JSON.stringify({ serverName: "hip-agy-codex_mcp" }),
});

if (!res.ok) {
  const txt = await res.text().catch(() => "");
  console.error(`RefreshMcpServers failed (${res.status}): ${txt}`);
  process.exit(1);
}
console.log("Refreshed MCP server: hip-agy-codex_mcp");
