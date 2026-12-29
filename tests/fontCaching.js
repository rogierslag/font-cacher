const assert = require("node:assert/strict");
const { test } = require("node:test");
const createCache = require("../src/cache");
const proxy = require("./proxy");

const bytes = Buffer.from([0x77, 0x4f, 0x46, 0x32, 0, 0xff, 0x80]);
function binary(body = bytes) {
  return new Response(body, {
    headers: {
      "Content-Type": "font/woff2",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

test("font files preserve bytes and reuse the path across query strings", async (t) => {
  const urls = [];
  const get = await proxy(t, (url) => {
    urls.push(url);
    return binary();
  });
  for (const version of [1, 2]) {
    const response = await get("/font/latin/a.woff2?v=" + version);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "font/woff2");
    assert.equal(response.headers.get("cache-control"), "public, max-age=3600");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  }
  assert.deepEqual(urls, ["https://fonts.gstatic.com/s/latin/a.woff2"]);
});

test(
  "concurrent kit requests keep encoded queries and bytes separate",
  { timeout: 5000 },
  async (t) => {
    const slow = Promise.withResolvers();
    const started = Promise.withResolvers();
    const urls = [];
    const get = await proxy(t, (url) => {
      urls.push(url);
      if (url.endsWith("kit=a%2Bb&v=1")) {
        started.resolve();
        return slow.promise;
      }
      return binary(Buffer.from([0xff, 0]));
    });
    const a = "/fontKit/font?kit=a%2Bb&v=1",
      b = "/fontKit/font?kit=a+b&v=1";
    const first = get(a);
    await started.promise;
    const second = await get(b);
    slow.resolve(binary());
    for (const response of [await first, await get(a)])
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    for (const response of [second, await get(b)])
      assert.deepEqual(
        Buffer.from(await response.arrayBuffer()),
        Buffer.from([0xff, 0]),
      );
    assert.deepEqual(urls, [
      "https://fonts.gstatic.com/l/font?kit=a%2Bb&v=1",
      "https://fonts.gstatic.com/l/font?kit=a+b&v=1",
    ]);
  },
);

test("font kits with the same kit value but different versions stay separate", async (t) => {
  const urls = [];
  const get = await proxy(t, (url) => {
    urls.push(url);
    return binary(Buffer.from([Number(new URL(url).searchParams.get("v"))]));
  });
  for (const version of [1, 2, 1, 2]) {
    const response = await get(`/fontKit/font?kit=shared&v=${version}`);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      Buffer.from([version]),
    );
  }
  assert.deepEqual(urls, [
    "https://fonts.gstatic.com/l/font?kit=shared&v=1",
    "https://fonts.gstatic.com/l/font?kit=shared&v=2",
  ]);
});

test(
  "overlapping misses for the same file never serve a partial body",
  { timeout: 5000 },
  async (t) => {
    let stream;
    const started = Promise.withResolvers();
    let calls = 0;
    const get = await proxy(t, () => {
      if (++calls > 1) return binary();
      return binary(
        new ReadableStream({
          start(controller) {
            stream = controller;
            controller.enqueue(bytes.subarray(0, 3));
            started.resolve();
          },
        }),
      );
    });
    const path = "/font/overlap.woff2";
    const first = get(path);
    await started.promise;
    const second = await get(path);
    stream.enqueue(bytes.subarray(3));
    stream.close();
    const responses = [await first, second];
    const before = calls;
    responses.push(await get(path));
    for (const response of responses)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    assert.equal(calls, before);
  },
);

function cache(t, size, random = 0.5) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 1000 });
  t.mock.method(Math, "random", () => random);
  return createCache("test", size);
}

test("eviction prefers the least recently read entry", (t) => {
  const c = cache(t, 3);
  c.addToCache("a", {}, "A");
  t.mock.timers.tick(1);
  c.addToCache("b", {}, "B");
  t.mock.timers.tick(1);
  c.getFromCache("a");
  t.mock.timers.tick(1);
  c.addToCache("c", {}, "C");
  assert.equal(c.stats().size, 3);
  c.addToCache("c", {}, "updated");
  assert.equal(c.stats().size, 3);
  t.mock.timers.tick(1);
  assert.equal(c.getFromCache("a").body, "A");
  c.addToCache("d", {}, "D");
  assert.equal(c.getFromCache("b"), null);
  assert.equal(c.getFromCache("d").body, "D");
  assert.equal(c.stats().size, 3);
});

test("a one-entry cache retains the first item until replaced", (t) => {
  const c = cache(t, 1);
  c.addToCache("a", {}, "A");
  assert.equal(c.getFromCache("a")?.body, "A");
  t.mock.timers.tick(1);
  c.addToCache("b", {}, "B");
  assert.equal(c.getFromCache("a"), null);
  assert.equal(c.getFromCache("b").body, "B");
});

test("sampled reads trim at 80% utilisation but leave smaller caches alone", (t) => {
  const c = cache(t, 5, 0);
  for (const key of ["a", "b", "c"]) {
    c.addToCache(key, {}, key);
    t.mock.timers.tick(1);
  }
  assert.equal(c.getFromCache("c").body, "c");
  assert.equal(c.stats().size, 3);
  c.addToCache("d", {}, "d");
  assert.equal(c.stats().usageRatio, 0.8);
  assert.equal(c.getFromCache("d").body, "d");
  assert.equal(c.stats().size, 3);
  assert.equal(c.getFromCache("a"), null);
});

test("hourly pruning expires entries by insertion time even after a hit", (t) => {
  t.mock.method(console, "log", () => {});
  const hour = 3600000;
  const c = cache(t, 10);
  c.addToCache("old", {}, "old");
  t.mock.timers.setTime(1000 + 7 * 24 * hour);
  t.mock.timers.tick(0);
  assert.equal(c.getFromCache("old").body, "old");
  c.addToCache("new", {}, "new");
  t.mock.timers.tick(hour);
  assert.equal(c.getFromCache("old"), null);
  assert.equal(c.getFromCache("new").body, "new");
});
