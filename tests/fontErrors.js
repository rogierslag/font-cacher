const assert = require("node:assert/strict");
const { test } = require("node:test");
const proxy = require("./proxy");

for (const prefix of ["/font/error-", "/fontKit/font?kit=error-"]) {
  for (const [status, expected] of [
    [404, 404],
    [503, 503],
    [206, 502],
    [204, 502],
    [200, 502],
  ]) {
    test(`${prefix}${status} rejects failed, partial or empty downloads and caches the recovery`, async (t) => {
      let calls = 0;
      const get = await proxy(t, () =>
        ++calls === 1
          ? new Response(
              status === 204 || status === 200 ? null : "incomplete",
              { status, headers: { "Cache-Control": "public, max-age=3600" } },
            )
          : new Response("recovered"),
      );
      const path = prefix + status;
      const failed = await get(path);
      assert.equal(failed.status, expected);
      assert.equal(failed.headers.get("cache-control"), "no-store");
      assert.equal(failed.headers.has("expires"), false);
      for (let i = 0; i < 2; i++) {
        const response = await get(path);
        assert.equal(response.status, 200);
        assert.equal(await response.text(), "recovered");
      }
      assert.equal(calls, 2);
    });
  }
}

test(
  "a late upstream failure leaves a successful cache fill intact",
  { timeout: 5000 },
  async (t) => {
    const started = Promise.withResolvers();
    const slow = Promise.withResolvers();
    let calls = 0;
    const get = await proxy(t, () => {
      if (++calls === 1) {
        started.resolve();
        return slow.promise;
      }
      return new Response("complete");
    });
    const path = "/font/late.woff2";
    const first = get(path);
    await started.promise;
    assert.equal(await (await get(path)).text(), "complete");
    slow.resolve(new Response("error", { status: 503 }));
    assert.equal((await first).status, 503);
    assert.equal(await (await get(path)).text(), "complete");
    assert.equal(calls, 2);
  },
);
