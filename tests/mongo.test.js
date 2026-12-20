const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const mongoose = require("mongoose");
const models = require("../src/models");
const { createApp } = require("../src/app");
const { createMeta } = require("../src/services/meta");
const { tick } = require("../src/jobs/worker");
const { retention } = require("../src/services/activity");
const { hash } = require("../src/utils/security");

test(
  "MongoDB workflow: login, OAuth, CSRF, connector, verification, schedules, worker, SSE, counters, deletion, cleanup",
  { skip: !process.env.TEST_MONGODB_URI },
  async (t) => {
    const cfg = {
      production: false,
      secret: "a".repeat(40),
      key: randomBytes(32),
      version: "v25.0",
      appId: "1",
      appSecret: "example",
      redirect: "http://localhost/oauth/callback",
    };
    const source = "https://www.facebook.com/123/posts/456";
    let published = 0,
      deleted = 0,
      visibility = "EVERYONE",
      expired = false;
    const meta = createMeta(cfg, async (url, opts) => {
      const id = url.pathname.split("/").at(-1);
      let data;
      if (id === "access_token") data = { access_token: "user-oauth-token" };
      else if (id === "accounts")
        data = {
          data: [
            {
              id: "123",
              tasks: ["CREATE_CONTENT"],
              access_token: "valid-PAGE-TOKEN-123",
            },
          ],
        };
      else if (id === "me")
        data = expired
          ? { error: { code: 190 } }
          : { id: "123", name: "Test Page", category: "Test" };
      else if (id === "123_456")
        data = {
          id,
          from: { id: "123" },
          privacy: { value: visibility },
          is_published: true,
          message: "Test post",
        };
      else if (id === "feed") {
        published++;
        data = { id: "123_789" };
      } else if (id === "123_789" && opts.method === "DELETE") {
        deleted++;
        data = { success: true };
      } else data = { id, from: { id: "123" } };
      return new Response(JSON.stringify(data), {
        status: data.error ? 400 : 200,
      });
    });
    await mongoose.connect(process.env.TEST_MONGODB_URI, {
      dbName: `fbpagess_test_${randomBytes(6).toString("hex")}`,
      serverSelectionTimeoutMS: 10000,
    });
    t.after(async () => {
      await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    });
    await Promise.all(Object.values(models).map((x) => x.init()));
    const user = await models.User.create({
      email: "test@example.com",
      password: await hash("example password"),
    });
    const other = await models.User.create({
      email: "other@example.com",
      password: await hash("example password"),
    });
    const server = createApp(cfg, { meta }).listen(0, "127.0.0.1");
    t.after(() => new Promise((r) => server.close(r)));
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    async function login(email) {
      const sign = await fetch(base + "/login");
      const token = (await sign.text()).match(/name="token" value="([^"]+)/)[1];
      const logged = await fetch(base + "/login", {
        method: "POST",
        body: new URLSearchParams({
          email,
          password: "example password",
          token,
        }),
        headers: { Cookie: sign.headers.get("set-cookie").split(";")[0] },
        redirect: "manual",
      });
      assert.equal(logged.status, 303);
      const Cookie = logged.headers
        .get("set-cookie")
        .split(", ")
        .find((s) => s.startsWith("fbp_session="))
        .split(";")[0];
      const dashboard = await fetch(base + "/", { headers: { Cookie } });
      const csrf = (await dashboard.text()).match(
        /name="csrf-token" content="([^"]+)/,
      )[1];
      return { Cookie, "X-CSRF-Token": csrf };
    }
    const auth = await login(user.email);
    const request = (path, method = "GET", body, headers = auth) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          ...headers,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        redirect: "manual",
      });
    const api = (path, ...args) => request(`/api${path}`, ...args);
    assert.equal(
      (
        await api(
          "/settings",
          "PATCH",
          { speed: "fast" },
          { Cookie: auth.Cookie },
        )
      ).status,
      403,
    );
    const oauth = await (await api("/oauth/start", "POST", {})).json();
    const state = new URL(oauth.url).searchParams.get("state");
    assert.match(
      (
        await request(`/oauth/callback?code=example&state=${state}`)
      ).headers.get("location"),
      /connected/,
    );
    assert.match(
      (
        await request(`/oauth/callback?code=example&state=${state}`)
      ).headers.get("location"),
      /failed/,
    );
    const added = await api("/pages/token", "POST", {
      token: "valid-PAGE-TOKEN-123",
    });
    assert.equal(added.status, 200);
    const stored = await added.json();
    assert.ok(!JSON.stringify(stored).includes("valid-PAGE-TOKEN"));
    const page = stored.page._id;
    const otherAuth = await login(other.email);
    assert.equal(
      (await api("/pages/recheck", "POST", { page }, otherAuth)).status,
      422,
    );
    visibility = "CUSTOM";
    const privateResult = await (
      await api("/verify", "POST", { page, url: source })
    ).json();
    assert.equal(privateResult.post.verified, false);
    assert.equal(
      (await api("/jobs", "POST", { page, url: source })).status,
      422,
    );
    visibility = "EVERYONE";
    const queued = await api("/jobs", "POST", {
      page,
      url: source,
      runAt: new Date(Date.now() + 60000).toISOString(),
    });
    assert.equal(queued.status, 201);
    const job = await models.ScheduledPost.findOne({ user: user._id });
    assert.equal(
      (
        await api(`/jobs/${job._id}`, "PATCH", {
          runAt: new Date(Date.now() + 120000).toISOString(),
        })
      ).status,
      200,
    );
    assert.equal(
      (await api("/jobs", "POST", { page, url: source })).status,
      409,
    );
    await models.ScheduledPost.updateOne(
      { _id: job._id },
      { $set: { runAt: new Date(Date.now() - 1000) } },
    );
    await api("/control/pause", "POST", {});
    await tick(meta);
    assert.equal(published, 0);
    await api("/control/resume", "POST", {});
    await tick(meta);
    assert.equal(published, 1);
    assert.equal((await models.ScheduledPost.findById(job)).status, "success");
    const sse = await api("/stream");
    const reader = sse.body.getReader();
    const frame = new TextDecoder().decode((await reader.read()).value);
    assert.match(frame, /event: dashboard/);
    assert.match(frame, /"success":1/);
    await reader.cancel();
    const history = await (await api("/jobs?status=success&q=Test")).json();
    assert.equal(history.total, 1);
    assert.equal(history.items[0].resultId, "123_789");
    assert.equal(
      (await api(`/jobs/${job._id}/delete-post`, "POST", { confirm: "wrong" }))
        .status,
      409,
    );
    assert.equal(
      (
        await api(`/jobs/${job._id}/delete-post`, "POST", {
          confirm: "123_789",
        })
      ).status,
      200,
    );
    assert.equal(deleted, 1);
    await api("/settings", "PATCH", { retention: 1 });
    await models.ActivityLog.create({
      user: user._id,
      level: "info",
      message: "Old fixture",
      createdAt: new Date(Date.now() - 7200000),
    });
    await retention();
    assert.equal(
      await models.ActivityLog.countDocuments({ message: "Old fixture" }),
      0,
    );
    assert.match(
      (await api("/logs/download")).headers.get("content-disposition"),
      /fbpagess-activity.json/,
    );
    await api("/logs", "DELETE");
    assert.equal(
      await models.ActivityLog.countDocuments({ user: user._id }),
      0,
    );
    assert.equal(
      await models.ScheduledPost.countDocuments({ user: user._id }),
      1,
    );
    expired = true;
    assert.equal((await api("/pages/recheck", "POST", { page })).status, 422);
    assert.equal((await models.FacebookPage.findById(page)).status, "invalid");
    await api("/pages/disconnect", "POST", { page });
    assert.equal(
      (await models.FacebookPage.findById(page).select("+credential"))
        .credential,
      undefined,
    );
    assert.equal((await api("/logout", "POST", {})).status, 200);
    assert.equal((await api("/dashboard")).status, 401);
  },
);
