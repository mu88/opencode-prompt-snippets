const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const source = readFileSync(join(__dirname, "../gui/init.js"), "utf8");

function startPlugin({ directory = "/project", server = "local" } = {}) {
  const requests = [];
  const jobs = [];
  const listeners = new Map();
  const signal = (name) => ({ Connect: (listener) => listeners.set(name, listener) });
  const services = {
    App: { RouteChanged: signal("route") },
    Composer: { Directory: () => directory },
    Server: {
      Connected: signal("connected"),
      OnEvent: (name) => signal(name),
      RequestAsync: (method, path, body, options) => new Promise((resolve, reject) => {
        requests.push({ method, path, body, options, resolve, reject });
      }),
    },
    Servers: { Current: () => server },
  };
  const module = { exports: {} };
  runInNewContext(source, {
    module,
    require: () => ({ defineWindow: (setup) => setup }),
    task: { spawn: (job) => jobs.push(job()) },
  });
  let provider;
  module.exports({
    GetService: (name) => services[name],
    AddMentionProvider: (spec) => { provider = spec; },
  });
  return {
    requests,
    jobs,
    navigate(nextDirectory, nextServer = server) {
      directory = nextDirectory;
      server = nextServer;
      listeners.get("route")();
    },
    emit(name, data) { listeners.get(name)(data); },
    query(text, location = directory) {
      const { prefix, query } = provider;
      if (prefix && !text.startsWith(prefix)) return [];
      return JSON.parse(JSON.stringify(query(prefix ? text.slice(prefix.length) : text, { directory: location })));
    },
  };
}

const document = (commands) => ({ type: "document", info: { commands } });
const response = (...entries) => ({ ok: true, json: entries });

test("suggests matching configured commands and inserts the resolved Markdown as plain text", async () => {
  const plugin = startPlugin({ directory: "/project & notes" });
  const template = "Keep it simple.\n\n- Explain trade-offs.";
  const [request] = plugin.requests;
  assert.equal(request.method, "GET");
  assert.equal(request.path, "/api/config?location%5Bdirectory%5D=%2Fproject%20%26%20notes");

  request.resolve(response(
    document({ review: { template: "Global review" }, simplify: { template: "Simplify" } }),
    { type: "directory", path: "/project & notes/.opencode" },
    document({ review: { template, description: "Review changes" }, refactor: { template: "Refactor" } }),
  ));
  await plugin.jobs[0];

  const expected = [{ id: "review", label: "review", description: "Review changes", text: template }];
  assert.deepEqual(plugin.query("REVI"), expected);
  assert.deepEqual(plugin.query("prompt:REVI"), expected);
  assert.deepEqual(plugin.query("r").map((item) => item.id), ["refactor", "review"]);
  assert.deepEqual(plugin.query("missing"), []);
  assert.deepEqual(plugin.query(""), []);
});

test("omits blank, unresolved and dynamic templates, including overrides of static templates", async () => {
  const plugin = startPlugin();

  plugin.requests[0].resolve(response(
    document({ review: { template: "Global review" } }),
    document({
      review: { template: "Review $ARGUMENTS" },
      lookup: { template: "Look up $1" },
      diff: { template: "!`git diff`" },
      blank: { template: " \n" },
      missing: { template: "{file:./missing.md}" },
      simple: { template: "Keep it simple." },
    }),
  ));
  await plugin.jobs[0];

  assert.deepEqual(plugin.query("prompt:").map((item) => item.id), ["simple"]);
});

test("finds a snippet by part of its name with or without the prompt prefix", async () => {
  const plugin = startPlugin();
  plugin.requests[0].resolve(response(document({
    "mu88-kiss": { template: "Keep it simple." },
    "mu88-delegate": { template: "Delegate implementation." },
  })));
  await plugin.jobs[0];

  const short = plugin.query("dele");
  const targeted = plugin.query("prompt:DELE");

  assert.deepEqual(short.map((item) => item.id), ["mu88-delegate"]);
  assert.deepEqual(targeted, short);
});

test("ignores responses from previously active locations and refreshes after a config change", async () => {
  const plugin = startPlugin();

  plugin.navigate("/other", "remote");
  assert.equal(plugin.requests[1].options.server, "remote");
  assert.deepEqual(plugin.query("prompt:"), []);
  plugin.requests[1].resolve(response(document({ current: { template: "Current project" } })));
  await plugin.jobs[1];
  plugin.requests[0].resolve(response(document({ old: { template: "Old project" } })));
  await plugin.jobs[0];

  assert.deepEqual(plugin.query("prompt:").map((item) => item.id), ["current"]);
  assert.deepEqual(plugin.query("prompt:", "/project"), []);
  plugin.emit("config.updated");
  plugin.requests[2].resolve(response(document({ updated: { template: "Updated project" } })));
  await plugin.jobs[2];
  assert.deepEqual(plugin.query("prompt:").map((item) => item.id), ["updated"]);
});

test("offers no stale suggestions after a failed refresh and retries on reconnect", async () => {
  const plugin = startPlugin();
  plugin.requests[0].resolve(response(document({ old: { template: "Old" } })));
  await plugin.jobs[0];

  plugin.emit("config.updated");
  plugin.requests[1].reject(new Error("offline"));
  await plugin.jobs[1];
  assert.deepEqual(plugin.query("prompt:"), []);
  plugin.emit("connected", true);
  plugin.requests[2].resolve(response(document({ current: { template: "Current" } })));
  await plugin.jobs[2];

  assert.deepEqual(plugin.query("prompt:").map((item) => item.id), ["current"]);
});

test("uses the default location before a workspace is selected and bounds broad suggestions", async () => {
  const plugin = startPlugin({ directory: "", server: null });
  const commands = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [
    `template-${String(index).padStart(2, "0")}`,
    { template: `Snippet ${index}` },
  ]));
  assert.equal(plugin.requests[0].path, "/api/config");

  plugin.requests[0].resolve(response(document(commands)));
  await plugin.jobs[0];

  assert.equal(plugin.query("prompt:").length, 32);
  assert.equal(plugin.query("template-39")[0].text, "Snippet 39");
});
