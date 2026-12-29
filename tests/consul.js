const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const http = require("node:http");
const path = require("node:path");
const { test } = require("node:test");

for (const failure of [null, "register", "deregister"]) {
  test(`Consul lifecycle: ${failure || "success"}`, async (t) => {
    const requests = [];
    const agent = http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push({ method: req.method, url: req.url, body });
      res.writeHead(req.url.includes(`/${failure}`) ? 500 : 200);
      res.end();
    });
    agent.listen(8500, "127.0.0.1");
    await once(agent, "listening");
    const child = spawn(process.execPath, ["src/index.js"], {
      cwd: path.resolve(__dirname, ".."),
      env: {
        ...process.env,
        CONSUL_HOST: "127.0.0.1",
        SERVICE_HOST: "127.0.0.1",
        PORT: "19117",
        MAX_CSS_ENTRIES: "invalid",
        MAX_FONT_ENTRIES: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const exited = once(child, "exit");
    const timeout = setTimeout(() => child.kill("SIGKILL"), 10000);
    try {
      if (failure !== "register") {
        const deadline = Date.now() + 5000;
        while (
          !output.includes("Successfully registered") &&
          Date.now() < deadline
        ) {
          if (child.exitCode !== null) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.match(output, /Successfully registered/, output);
        if (!failure)
          await t.test(
            "cache defaults and process memory statistics",
            checkStats,
          );
        child.kill("SIGTERM");
      }
      const [code, signal] = await exited;
      assert.equal(signal, null, output);
      assert.equal(code, failure === "register" ? 1 : 0, output);
      const registration = requests.find(
        (r) => r.url === "/v1/agent/service/register",
      );
      assert.ok(registration, output);
      assert.equal(registration.method, "PUT");
      const service = JSON.parse(registration.body);
      assert.equal(service.Name, "font-cacher");
      assert.equal(service.Port, 19117);
      if (failure !== "register") {
        assert.ok(
          requests.some(
            (r) => r.url === `/v1/agent/service/deregister/${service.ID}`,
          ),
        );
        assert.match(output, /Server has shut down/);
      }
      if (failure)
        assert.match(output, /Could not (register|deregister) with consul/);
    } finally {
      clearTimeout(timeout);
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      await exited;
      agent.closeAllConnections();
      await new Promise((resolve) => agent.close(resolve));
    }
  });
}

async function checkStats() {
  const stats = async (name) => {
    const response = await fetch("http://127.0.0.1:19117/_stats/" + name);
    assert.equal(response.status, 200);
    return response.json();
  };
  const memory = await stats("memory");
  assert.ok(memory.serviceId);
  for (const key of [
    "rss",
    "heapTotal",
    "heapUsed",
    "external",
    "arrayBuffers",
  ]) {
    const bytes = memory.bytes[key];
    assert.ok(Number.isInteger(bytes) && bytes >= 0);
    assert.equal(
      memory.megabytes[key],
      Math.round((bytes * 100) / 1024 ** 2) / 100,
    );
  }
  assert.ok(memory.bytes.rss > 0);
  for (const name of ["css", "font", "fontKit"]) {
    const cache = await stats(name);
    assert.equal(cache.serviceId, memory.serviceId);
    assert.equal(cache.maxSize, name === "css" ? 500 : 250);
  }
}
