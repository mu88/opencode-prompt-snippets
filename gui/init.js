const plugin = require("@opencode/plugin");

function configuredSnippets(entries) {
  const commands = new Map();
  for (const entry of entries) {
    if (entry.type !== "document") continue;
    for (const [name, command] of Object.entries(entry.info.commands ?? {})) {
      commands.set(name, command);
    }
  }

  const snippets = [];
  for (const [name, command] of commands) {
    const text = command.template.trim();
    if (!text || /\$(?:ARGUMENTS|[1-9]\d*)|!`[^`]+`|\{file:[^}]+\}/.test(text)) continue;
    snippets.push({ id: name, label: name, description: command.description, text });
  }
  return snippets.sort((left, right) => left.label.localeCompare(right.label));
}

module.exports = plugin.defineWindow((ctx) => {
  const App = ctx.GetService("App");
  const Composer = ctx.GetService("Composer");
  const Server = ctx.GetService("Server");
  const Servers = ctx.GetService("Servers");
  let location;

  function refresh(force = false) {
    const directory = Composer.Directory() || undefined;
    const server = Servers.Current() ?? undefined;
    if (!force && location && location.directory === directory && location.server === server) return;

    const current = { directory, server, snippets: [] };
    location = current;
    const path = directory ? `/api/config?location%5Bdirectory%5D=${encodeURIComponent(directory)}` : "/api/config";
    task.spawn(async () => {
      try {
        const response = await Server.RequestAsync("GET", path, undefined, { server });
        if (location === current && response.ok && Array.isArray(response.json)) {
          current.snippets = configuredSnippets(response.json);
        }
      } catch {
        // Leave suggestions empty until the server reconnects or the location changes.
      }
    });
  }

  ctx.AddMentionProvider({
    id: "configured-prompts",
    label: "Prompt snippets",
    query(text, context) {
      if (!text) return [];
      refresh();
      if (context.directory && context.directory !== location.directory) return [];
      const query = text.toLowerCase();
      const search = query.startsWith("prompt:") ? query.slice("prompt:".length) : query;
      return location.snippets.filter((snippet) => snippet.label.toLowerCase().includes(search)).slice(0, 32);
    },
  });

  App.RouteChanged.Connect(() => refresh());
  Server.Connected.Connect((connected) => { if (connected) refresh(true); });
  Server.OnEvent("config.updated").Connect(() => refresh(true));
  refresh();
});
