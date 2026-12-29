const dates = require("./dates");

const parser = require("ua-parser-js");
const log = require("./log");
const parseNumberOrDefault = require("./numberParser");
const parseCss = require("./cssParser");

const PUBLIC_URL_FONT = `${
  process.env.PUBLIC_URL || "http://localhost:3000"
}/font`;
const PUBLIC_URL_FONT_KIT = `${
  process.env.PUBLIC_URL || "http://localhost:3000"
}/fontKit`;
const MAX_CSS_ENTRIES = parseNumberOrDefault(process.env.MAX_CSS_ENTRIES, 500);

const { getFromCache, addToCache, stats } = require("./cache")(
  "css",
  MAX_CSS_ENTRIES,
);

const CSS_CACHE_CONTROL = process.env.CSS_CACHE_CONTROL || null;
if (CSS_CACHE_CONTROL) {
  log(
    "info",
    `Using a cache-control response for CSS of '${CSS_CACHE_CONTROL}'`,
  );
}

if (process.env.LOG_STATS) {
  // Log every six hours
  setInterval(() => console.log("css", stats()), 6 * 60 * 60 * 1000);
}

function respondWithCache(ctx, cached) {
  Object.entries(cached.headers).forEach((e) => ctx.set(e[0], e[1]));
  ctx.set("Expires", dates.oneYearInTheFuture());
  ctx.body = cached.body;
}

function cacheVariant(endpoint, querystring, userAgent) {
  const bypass = { cacheKey: null, match: "bypass" };
  if (!userAgent) return bypass;
  if (endpoint === "/css2") {
    return {
      cacheKey: `${endpoint}|${querystring}|${userAgent}`,
      match: "full-user-agent",
    };
  }
  try {
    const ua = parser(userAgent);
    if (!ua.browser?.name) return bypass;
    const name = ua.browser.name.toLowerCase();
    const major = ua.browser.major;
    const mobile = ua.device?.type === "mobile";
    return {
      cacheKey: `${endpoint}|${querystring}|${name}${mobile ? "-mobile" : ""}|${major}`,
      match: "browser",
      browser: { name, major, mobile },
    };
  } catch (e) {
    log("error", `Could not determine CSS cache key. Got ${e}`);
    return bypass;
  }
}

function diagnostic(match, browser, parsedCss) {
  const fonts = new Map();
  for (const { fontFamily, fontWeight, fontStyle } of parsedCss) {
    const font = { family: fontFamily, weight: fontWeight, style: fontStyle };
    fonts.set(JSON.stringify(font), font);
  }
  // An upstream font name must never terminate the CSS comment.
  return JSON.stringify({
    match,
    browser,
    fonts: [...fonts.values()],
  }).replaceAll("*/", "*\\/");
}

function safeParsedCss(css) {
  try {
    return parseCss(css);
  } catch (e) {
    log("error", `Could not parse incoming CSS due to ${e.toString()}`);
    return [];
  }
}

const css = async function css(ctx, retryCount = 0) {
  ctx.vary("User-Agent");
  const userAgentString = ctx.header["user-agent"];
  const queryString = ctx.querystring;

  const { cacheKey, match, browser } = cacheVariant(
    ctx.path,
    queryString,
    userAgentString,
  );

  const cached = getFromCache(cacheKey);
  if (cached) {
    // Cache hit, return and early terminate
    respondWithCache(ctx, cached);
    return;
  }

  const headers = {
    "user-agent": userAgentString,
    accept: ctx.header["accept"],
  };
  const forwardUrl = `https://fonts.googleapis.com${ctx.path}?${queryString}`;
  try {
    const result = await fetch(forwardUrl, {
      method: "get",
      headers,
    });
    const originalCss = await result.text();
    if (!result.ok) {
      ctx.status = result.status;
      ctx.type = result.headers.get("content-type") || "text/plain";
      ctx.set("Cache-Control", "no-store");
      ctx.body = originalCss;
      return;
    }

    // Redirect the actual font files to ourselves
    const replacedCss = originalCss
      .replace(
        // Normal font files
        /https:\/\/fonts\.gstatic\.com\/s/g,
        PUBLIC_URL_FONT,
      )
      .replace(
        // ?text= font sets (same caching mechanism can be used)
        /https:\/\/fonts\.gstatic\.com\/l/g,
        PUBLIC_URL_FONT_KIT,
      );

    const parsedCss = safeParsedCss(replacedCss);
    // Preload the requested subset, Latin and unlabelled legacy fonts.
    const requestedSubsets = [null, ctx.query.subset, "latin"];
    const links = parsedCss
      .filter((i) => requestedSubsets.includes(i.key))
      .map((i) => i.remoteSrc)
      .filter((i) => i)
      .map((url) => new URL(url))
      .map((url) => `${url.pathname}${url.search}`)
      // crossorigin required as Chrome doesnt preload it otherwise
      .map((path) => `<${path}>; as=font; rel=preload; crossorigin=anonymous`)
      .join(", ");

    const headersToCache = {
      "Content-Type": result.headers.get("content-type"),
      "Cache-Control": CSS_CACHE_CONTROL || result.headers.get("cache-control"),
      Date: result.headers.get("date"),
      "timing-allow-origin": "*",
      "access-control-allow-origin": "*",
      Status: "200",
    };
    if (ctx.query.noPush === undefined) {
      // Keep the existing opt-out for font preloads.
      headersToCache["Link"] = links;
    }
    if (result.headers.get("last-modified")) {
      // This is not always provided from upstream
      headersToCache["Last-Modified"] = result.headers.get("last-modified");
    }

    const details = diagnostic(match, browser, parsedCss);
    const cssToCache = `/*\n${details}\n*/\n\n${replacedCss}`;

    respondWithCache(ctx, addToCache(cacheKey, headersToCache, cssToCache));
  } catch (e) {
    if (retryCount < 3) {
      log(
        "warn",
        `Error occurred when fetching CSS data upstream. Will retry. ${e.toString()}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
      await css(ctx, retryCount + 1);
      return;
    }
    log(
      "error",
      `Error occurred when fetching CSS data upstream: ${e.toString()}`,
    );
    ctx.status = 503;
    ctx.body = "Upstream service failure";
  }
};
css.stats = function statistics(ctx, serviceId) {
  ctx.body = Object.assign({}, stats(), { serviceId });
};

module.exports = css;
