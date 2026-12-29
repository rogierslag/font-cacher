const { once } = require("node:events");
const Koa = require("koa");
const route = require("koa-route");

// Exercise the HTTP handlers locally. Only the upstream transport is stubbed.
module.exports = async function proxy(t, upstream) {
  const app = new Koa();
  const timers = t.mock.method(global, "setInterval", (callback, delay) => {
    const timer = require("node:timers").setInterval(callback, delay);
    t.after(() => clearInterval(timer));
    return timer;
  });
  const css = require("../src/css");
  const font = require("../src/font");
  const kit = require("../src/fontKit");
  timers.mock.restore();

  app.use(route.get("/css", (ctx) => css(ctx)));
  app.use(route.get("/css2", (ctx) => css(ctx)));
  app.use(route.get("/font/(.*)", (ctx) => font(ctx)));
  app.use(route.get("/fontKit/(.*)", (ctx) => kit(ctx)));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  await once(server, "listening");
  const request = global.fetch;
  t.mock.method(global, "fetch", upstream);
  return (path, headers) =>
    request(`http://127.0.0.1:${server.address().port}${path}`, { headers });
};
