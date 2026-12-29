# Font cacher

[How to run this yourself](#how-to-run-this-yourself)

Why would Google need to know your IP address for us to show you a page in Source Sans Pro?

At [Magnet.me](https://magnet.me/) we serve Google Fonts from our own domain. `font-cacher` rewrites the font URLs in the stylesheet and caches both the CSS and the font files. Your browser can reuse its connection to `magnet.me` without ever connecting to Google for those fonts.

In just over four days, one production instance served **99.36% of stylesheet lookups and 99.81% of font file lookups** from memory.

| Cache | Lookups | Hits | Misses | Cache slots used |
| --- | ---: | ---: | ---: | ---: |
| Stylesheets | 42,581 | 42,310 (99.36%) | 271 (0.64%) | 265/600 (44.17%) |
| Font files | 55,921 | 55,817 (99.81%) | 104 (0.19%) | 104/200 (52.00%) |

The entire Node.js process used just **33.8 MiB of resident memory**.

## Why run a proxy?

If you know exactly which font files you need, shipping them with your application is simpler. You also remove Google from the request path entirely.

We wanted to keep Google Fonts' browser-specific font selection without having to maintain the different variants ourselves. Proxying the stylesheet alone would still send the browser to `fonts.gstatic.com` for the actual files. Hence we rewrite those URLs as well.

The trade-off is that a cold cache still depends on Google. Of the 55,921 font file lookups above, 104 required an upstream fetch.

## What does Google still see?

On a cache miss Google sees the IP address of the proxy. The only browser headers we forward are `User-Agent` and `Accept`. Google uses the browser information to select the font format.

- For stylesheets we send the query string.
- For font files we send the requested path. For font kits we also include the query string.

A same-origin request can include the full page URL in the referrer. We drop it along with cookies, visitor IP headers, language preferences and browser client hints. Node.js can still send its own defaults, such as `Accept-Language: *` and `Sec-Fetch-Mode: cors`.

The query string still matters. Using `text=Magnet.me` for a logo makes sense. Using somebody's name to load just the characters needed for their profile sends that name to Google on a cache miss. The query and user agent can also end up in cache logs.

## How we load fonts at Magnet.me

On our homepage we know which stylesheet we'll need before the HTML is ready. Our page server includes it in the `103 Early Hints` response so the browser can start fetching it while we finish rendering the page.

```http
Link: </fonts/css?family=Source+Sans+Pro:400,400i,600,600i,700&display=swap&subset=latin>; as=style; rel=preload
```

The HTML references the same URL, so the page also works if the browser ignores the hint.

```html
<link rel="stylesheet"
      href="/fonts/css?family=Source+Sans+Pro:400,400i,600,600i,700&amp;display=swap&amp;subset=latin">
```

We hint the stylesheet because the browser and the characters on the page determine which font files we need. Preloading every weight and subset would waste bandwidth.

`font-cacher` itself can include `Link` preload headers for individual fonts on the CSS response. These arrive later.

I wrote about the original implementation in [Nailing UX with fast font delivery](https://medium.com/@Rogier.Slag/nailing-ux-with-fast-font-delivery-446693db7a59?sk=d71b6138294620628826f04b141041ac).

## How to run this yourself

Build the image from this checkout and set `PUBLIC_URL` to the URL the browser will use, without a trailing slash.

```sh
docker build -t font-cacher .
docker run --rm -p 127.0.0.1:3000:3000 -e PUBLIC_URL=https://example.com/fonts font-cacher
```

On the same host, add this location to the nginx HTTPS server to strip the `/fonts` prefix and the referrer.

```nginx
location ~ ^/fonts/(css2?$|font/|fontKit/) {
    rewrite ^/fonts/(.*)$ /$1 break;
    proxy_set_header Referer "";
    proxy_pass http://127.0.0.1:3000;
}
```

Replace `https://fonts.googleapis.com/css2` with `/fonts/css2` in your HTML. The same applies to `/css`. Leave the query string intact, including repeated `family` parameters and variable font ranges.

```html
<link rel="stylesheet" href="/fonts/css2?family=Crimson+Pro:wght@200..900&amp;display=swap">
```

### Verify the deployment

- **Privacy.** With the browser cache disabled, confirm that both CSS and fonts load from your domain. Remove any Google Fonts preconnects. On a cold proxy cache, inspect the outgoing headers and query using synthetic data. Check the generated CSS and logs for the same values.
- **Caching.** Repeat the request against the same instance and compare `hits` on `/_stats/css`, `/_stats/font` and, for custom text subsets, `/_stats/fontKit`.
- **Rendering.** Compare the first font request and first visible text with cold and warm caches. The cache hit rate alone can't tell you when somebody could read the page.

The same checks help you explain which data you need under [GDPR Articles 5 and 25](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng) and assess the remaining dependency on Google Fonts as part of an [ISO/IEC 27001](https://www.iso.org/standard/27001) risk review.

## Reference

<details>
<summary>Configuration, cache behaviour and monitoring</summary>

Each process has three in-memory caches. Restarting it empties all three. Every hour it removes entries added more than seven days ago. Entries can be evicted sooner when a cache fills up. The limits count entries, so monitor memory separately.

Both CSS endpoints vary on `User-Agent`. Preserve `Vary: User-Agent` at the edge. Internally, `/css` groups recognised browsers by name, major version and mobile status. `/css2` uses the full user agent, which can result in more entries for the same query.

The JSON comment at the top of each stylesheet lists the returned typefaces and how we matched the request. For `/css` it shows the browser family, major version and mobile flag shared by that cache entry. For `/css2` it reports `full-user-agent`. A request that skips the cache reports `bypass`. We omit the raw query and user agent from the comment.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PUBLIC_URL` | `http://localhost:3000` | Public base URL for rewritten font and font kit URLs |
| `PORT` | `3000` | HTTP port |
| `MAX_CSS_ENTRIES` | `500` | Shared limit for both stylesheet endpoints |
| `MAX_FONT_ENTRIES` | `250` | Separate limit for each of the font and font kit caches |
| `CSS_CACHE_CONTROL` | Upstream value | Override the stylesheet response's `Cache-Control` header |
| `FONT_CACHE_CONTROL` | Upstream value | Override the font and font kit response's `Cache-Control` header |
| `LOG_STATS` | Unset | Any non-empty value logs cache statistics every six hours |
| `CONSUL_HOST` | Unset | Set to enable Consul registration |
| `SERVICE_HOST` | Unset | Address Consul uses to reach the instance for health checks |

Keep `/_health` and `/_stats/{css,font,fontKit,memory}` internal. The health check tells you the process is responding. It doesn't check whether Google Fonts is reachable.

</details>

<details>
<summary>Development and CI</summary>

Use the Node version in [`.nvmrc`](.nvmrc) and Yarn Classic. The Consul tests use a local stub and require ports 8500 and 19117 to be free.

```sh
yarn install --frozen-lockfile
yarn run check
docker build --pull --tag font-cacher:ci .
bash scripts/docker-smoke.sh font-cacher:ci
```

[CI](.github/workflows/ci.yml) checks formatting, syntax, tests and the container's health and statistics endpoints. The smoke test doesn't contact Google Fonts or Consul.

</details>
