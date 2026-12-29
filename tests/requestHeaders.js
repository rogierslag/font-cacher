const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createServer } = require("node:http");
const { once } = require("node:events");
const proxy = require("./proxy");

const visitor = {
  "User-Agent": "Mozilla/5.0 Chrome/130.0.0.0",
  Accept: "*/*",
  Cookie: "session=private",
  Authorization: "Bearer private",
  Forwarded: "for=192.0.2.1",
  "X-Forwarded-For": "192.0.2.1",
  "X-Real-IP": "192.0.2.1",
  Referer: "https://example.org/account/private",
  "Accept-Language": "nl-NL,nl;q=0.9",
  "Sec-CH-UA": '"Example";v="130"',
  "Sec-CH-UA-Platform": '"Example OS"',
  "Sec-CH-UA-Mobile": "?1",
  "Sec-Fetch-Site": "same-origin",
  "Sec-Fetch-Dest": "style",
};

test("only User-Agent and Accept reach the upstream client on a miss", async (t) => {
  const requests = [];
  const upstream = createServer((req, res) => {
    requests.push(req.headers);
    res.setHeader("Content-Type", "text/css");
    res.end("/* test */");
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const fetchLocal = global.fetch;
  const forwarded = [];
  const get = await proxy(t, (url, options) => {
    forwarded.push(Object.fromEntries(new Headers(options.headers)));
    return fetchLocal(`http://127.0.0.1:${upstream.address().port}/`, options);
  });
  for (const path of [
    "/css?family=Privacy",
    "/css2?family=Privacy",
    "/font/privacy.woff2",
    "/fontKit/font?kit=privacy",
  ]) {
    const response = await get(path, visitor);
    assert.equal(response.status, 200);
    await response.arrayBuffer();
    assert.deepEqual(
      forwarded.shift(),
      { "user-agent": visitor["User-Agent"], accept: visitor.Accept },
      path,
    );
    const sent = requests.shift();
    assert.equal(sent["user-agent"], visitor["User-Agent"]);
    for (const key of Object.keys(visitor)) {
      if (!["Accept", "User-Agent", "Accept-Language"].includes(key))
        assert.equal(sent[key.toLowerCase()], undefined, key);
    }
    // Node's fetch may supply its own wildcard language preference.
    assert.ok([undefined, "*"].includes(sent["accept-language"]));
  }
  assert.equal(requests.length, 0);
});
