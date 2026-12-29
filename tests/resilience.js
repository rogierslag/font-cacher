const assert = require("node:assert/strict");
const { test } = require("node:test");
const parse = require("../src/numberParser");
const createCache = require("../src/cache");
const proxy = require("./proxy");

test("missing and invalid cache settings fall back to the configured default", () => {
  for (const value of [undefined, null, "", "-1", "12px", "01", " 12", "abc"])
    assert.equal(parse(value, 250), 250, String(value));
  assert.equal(parse("600", 250), 600);
});

test(
  "non-finite cache settings cannot disable the size limit",
  { todo: "The numeric parser accepts NaN and Infinity" },
  () => {
    assert.deepEqual(
      ["NaN", "Infinity"].map((value) => parse(value, 250)),
      [250, 250],
    );
  },
);

test("statistics distinguish bypasses, misses, hits and replacements", (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const c = createCache("stats", 4);
  const initial = c.stats();
  assert.equal(initial.hitRatio, 0);
  assert.equal(initial.usageRatio, 0);
  c.getFromCache(null);
  c.addToCache(null, {}, "ignored");
  c.getFromCache("a");
  c.addToCache("a", {}, "old");
  c.getFromCache("a");
  c.addToCache("a", {}, "new");
  assert.equal(c.getFromCache("a").body, "new");
  assert.deepEqual(c.stats(), {
    started: initial.started,
    size: 1,
    maxSize: 4,
    usageRatio: 0.25,
    hits: 2,
    misses: 1,
    hitRatio: 2 / 3,
  });
});

for (const path of [
  "/css?family=Timeout",
  "/font/timeout.woff2",
  "/fontKit/font?kit=timeout",
]) {
  test(
    `${path} stops after three retries and recovers on the next request`,
    { timeout: 5000 },
    async (t) => {
      let calls = 0;
      const get = await proxy(t, () => {
        if (++calls <= 4)
          throw new DOMException("upstream timed out", "TimeoutError");
        return new Response("/* recovered */", {
          headers: {
            "Content-Type": path.startsWith("/css") ? "text/css" : "font/woff2",
          },
        });
      });
      const headers = { "User-Agent": "Mozilla/5.0 Chrome/130.0.0.0" };
      const failed = await get(path, headers);
      assert.equal(failed.status, 503);
      assert.equal(calls, 4);
      for (let i = 0; i < 2; i++) {
        const response = await get(path, headers);
        assert.equal(response.status, 200);
        assert.match(await response.text(), /recovered/);
      }
      assert.equal(calls, 5);
    },
  );
}
for (const path of [
  "/font/interrupted.woff2",
  "/fontKit/font?kit=interrupted",
]) {
  test(`${path} discards partial downloads before retrying`, async (t) => {
    let calls = 0;
    const get = await proxy(t, () => {
      if (++calls > 1) return new Response("complete");
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from("partial"));
          },
          pull(controller) {
            controller.error(new Error("connection reset"));
          },
        }),
      );
    });
    for (let i = 0; i < 2; i++)
      assert.equal(await (await get(path)).text(), "complete");
    assert.equal(calls, 2);
  });
}
