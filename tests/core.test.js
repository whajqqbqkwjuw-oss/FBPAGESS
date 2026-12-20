const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { spawnSync } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { createApp } = require("../src/app");
const { createMeta } = require("../src/services/meta");
const { parsePost, date } = require("../src/validators");
const { hash, encrypt, decrypt, equal } = require("../src/utils/security");
const cfg = {
  production: false,
  key: randomBytes(32),
  secret: "s".repeat(40),
  version: "v25.0",
  appId: "1",
  appSecret: "private-secret",
  redirect: "https://example.org/oauth/callback",
};
const url = "https://www.facebook.com/123/posts/456";
const post = {
  id: "123_456",
  from: { id: "123" },
  message: "Example",
  privacy: { value: "EVERYONE" },
  is_published: true,
};
const page = { pageId: "123" };
const response = (x, status = 200) =>
  new Response(JSON.stringify(x), { status });
test("startup rejects missing configuration without printing a URI", () => {
  const run = spawnSync(process.execPath, ["index.js"], {
    env: { PATH: process.env.PATH, MONGODB_URI: "mongodb://must-not-log" },
    encoding: "utf8",
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /TOKEN_ENCRYPTION_KEY is required/);
  assert.doesNotMatch(run.stderr, /must-not-log/);
});
test("numeric post parser canonicalizes and enforces Page ownership and URL scope", () => {
  assert.deepEqual(parsePost(url + "?ref=feed", "123"), {
    sourceId: "123_456",
    url,
  });
  assert.deepEqual(
    parsePost("https://m.facebook.com/story.php?story_fbid=456&id=123", "123"),
    { sourceId: "123_456", url },
  );
  for (const invalid of [
    "https://facebook.com.example.com/123/posts/456",
    "http://facebook.com/123/posts/456",
    "https://www.facebook.com/share/p/456",
    "https://www.facebook.com/321/posts/456",
    "https://u@www.facebook.com/123/posts/456",
    "https://www.facebook.com/story.php?story_fbid=456&id=123&id=124",
    "https://www.facebook.com/123/posts/pfbid123",
  ])
    assert.throws(() => parsePost(invalid, "123"));
  assert.throws(() => date("2020-01-01"));
  assert.throws(() => date("invalid"));
  assert.ok(date(new Date(Date.now() + 60000).toISOString()) > new Date());
});
test("password hashing and encrypted Page credentials round trip with context isolation", async () => {
  const digest = await hash("a strong password");
  assert.ok(
    equal(digest, await hash("a strong password", digest.split(":")[0])),
  );
  assert.notEqual(digest, await hash("a strong password"));
  assert.equal(equal("é", "a"), false);
  const encrypted = encrypt("credential", cfg.key, "user:123");
  assert.equal(decrypt(encrypted, cfg.key, "user:123"), "credential");
  assert.notEqual(encrypted, encrypt("credential", cfg.key, "user:123"));
  assert.throws(() => decrypt(encrypted, cfg.key, "other:123"));
});
test("Graph Page identity, preview, publish and delete use authenticated official operations", async () => {
  const calls = [];
  const meta = createMeta(cfg, async (u, opts) => {
    calls.push([u, opts]);
    const p = u.pathname.split("/").at(-1);
    return response(
      p === "me"
        ? { id: "123", name: "Page", category: "Community" }
        : p === "feed"
          ? { id: "123_789" }
          : opts.method === "DELETE"
            ? { success: true }
            : p === "123_789"
              ? { id: p, from: { id: "123" } }
              : post,
    );
  });
  assert.deepEqual(await meta.identify("PAGE_TOKEN"), {
    pageId: "123",
    name: "Page",
  });
  const source = await meta.inspect(page, "PAGE_TOKEN", url);
  assert.equal(source.verified, true);
  assert.equal(source.message, "Example");
  assert.equal(await meta.publish(page, "PAGE_TOKEN", source), "123_789");
  await meta.remove(page, "PAGE_TOKEN", "123_789");
  assert.deepEqual(
    calls.map(([u, o]) => [u.pathname, o.method]),
    [
      ["/v25.0/me", "GET"],
      ["/v25.0/123_456", "GET"],
      ["/v25.0/123/feed", "POST"],
      ["/v25.0/123_789", "GET"],
      ["/v25.0/123_789", "DELETE"],
    ],
  );
  for (const [u, o] of calls) {
    assert.equal(u.hostname, "graph.facebook.com");
    assert.ok(!u.href.includes("PAGE_TOKEN"));
    assert.equal(o.headers.Authorization, "Bearer PAGE_TOKEN");
    assert.equal(o.redirect, "error");
  }
  assert.equal(calls[2][1].body.get("link"), url);
});
test("unknown, private or unpublished sources do not pass public verification", async () => {
  for (const data of [
    { ...post, privacy: undefined },
    { ...post, privacy: { value: "CUSTOM" } },
    { ...post, is_published: false },
    { ...post, is_published: "true" },
  ]) {
    const meta = createMeta(cfg, async () => response(data));
    assert.equal((await meta.inspect(page, "TOKEN", url)).verified, false);
  }
  await assert.rejects(
    createMeta(cfg, async () =>
      response({ ...post, from: { id: "987" } }),
    ).inspect(page, "TOKEN", url),
    /ownership/,
  );
  await assert.rejects(
    createMeta(cfg, async () =>
      response({ id: "123", name: "Person" }),
    ).identify("USER_TOKEN"),
    /Page access token/,
  );
});
test("Graph errors are redacted and ambiguous writes are marked as such", async () => {
  const expired = createMeta(cfg, async () =>
    response({ error: { code: 190, message: "SECRET" } }, 400),
  );
  await assert.rejects(
    expired.identify("SECRET"),
    (e) => e.code === 190 && !e.message.includes("SECRET"),
  );
  const limited = createMeta(cfg, async () =>
    response({ error: { code: 4 } }, 400),
  );
  await assert.rejects(limited.identify("SECRET"), (e) => e.status === 429);
  const offline = createMeta(cfg, async () => {
    throw Error("SECRET");
  });
  await assert.rejects(
    offline.publish(page, "SECRET", { url }),
    (e) => e.uncertain && !e.message.includes("SECRET"),
  );
  const badResult = createMeta(cfg, async () => response({ id: "999_789" }));
  await assert.rejects(
    badResult.publish(page, "SECRET", { url }),
    (e) => e.uncertain,
  );
});
test("OAuth uses a form POST exchange and filters Pages to eligible tasks", async () => {
  const calls = [];
  const meta = createMeta(cfg, async (u, o) => {
    calls.push([u, o]);
    return response(
      calls.length === 1
        ? { access_token: "USER_TOKEN" }
        : {
            data: [
              {
                id: "123",
                tasks: ["CREATE_CONTENT"],
                access_token: "PAGE_TOKEN",
              },
              { id: "124", tasks: ["ANALYZE"], access_token: "OTHER_TOKEN" },
            ],
          },
    );
  });
  assert.deepEqual(
    (await meta.oauth("CODE")).map((p) => p.id),
    ["123"],
  );
  assert.equal(calls[0][1].method, "POST");
  assert.equal(calls[0][1].body.get("code"), "CODE");
  assert.equal(calls[0][1].body.get("client_secret"), cfg.appSecret);
  assert.equal(calls[1][1].headers.Authorization, "Bearer USER_TOKEN");
  for (const [u] of calls)
    assert.doesNotMatch(u.href, /CODE|TOKEN|private-secret/);
});
test("HTTP health, route protection, login CSRF, static dashboard assets and HTTPS enforcement", async (t) => {
  let ready = true;
  const server = createApp(cfg, { ready: () => ready }).listen(0, "127.0.0.1");
  t.after(() => new Promise((r) => server.close(r)));
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base + "/healthz")).status, 200);
  ready = false;
  assert.equal((await fetch(base + "/healthz")).status, 503);
  ready = true;
  const root = await fetch(base + "/", { redirect: "manual" });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), "/login");
  assert.equal((await fetch(base + "/api/history")).status, 401);
  const login = await fetch(base + "/login");
  assert.match(
    login.headers.get("content-security-policy"),
    /script-src 'self'/,
  );
  assert.match(login.headers.get("set-cookie"), /HttpOnly/);
  assert.match(await login.text(), /name="token" value="[\w-]{43}"/);
  assert.equal(
    (
      await fetch(base + "/login", {
        method: "POST",
        body: new URLSearchParams({
          password: "pass",
          email: "foo@example.com",
        }),
      })
    ).status,
    403,
  );
  assert.equal((await fetch(base + "/css/app.css")).status, 200);
  assert.equal((await fetch(base + "/assets/icons/layers.svg")).status, 200);
  const secure = createApp(
    { ...cfg, production: true },
    { ready: () => true },
  ).listen(0, "127.0.0.1");
  t.after(() => new Promise((r) => secure.close(r)));
  await once(secure, "listening");
  const secureUrl = `http://127.0.0.1:${secure.address().port}/login`;
  assert.equal((await fetch(secureUrl)).status, 400);
  assert.match(
    (
      await fetch(secureUrl, { headers: { "X-Forwarded-Proto": "https" } })
    ).headers.get("set-cookie"),
    /__Host-fbp_login=.*Secure/,
  );
});
