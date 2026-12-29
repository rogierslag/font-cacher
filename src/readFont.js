// We request the entire file. A partial response cannot populate the cache.
module.exports = async function readFont(ctx, result) {
  if (result.status === 200) {
    const body = Buffer.from(await result.arrayBuffer());
    if (body.length) return body;
  } else {
    await result.body?.cancel();
  }

  ctx.status = result.status >= 400 ? result.status : 502;
  ctx.set("Cache-Control", "no-store");
  ctx.body = "Upstream font unavailable";
  return null;
};
