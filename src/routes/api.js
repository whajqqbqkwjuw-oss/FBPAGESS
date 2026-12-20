const express = require("express");
const { rateLimit } = require("express-rate-limit");
const {
  User,
  FacebookPage,
  ScheduledPost,
  PublishedPost,
  ActivityLog,
  ApplicationSettings,
  Session,
} = require("../models");
const { retention } = require("../config");
const { HttpError, bad, date, id } = require("../validators");
const { encrypt, random } = require("../utils/security");
const { log, clean } = require("../services/activity");
const { snapshot, settingsFor, logs } = require("../services/dashboard");
const { stream } = require("../realtime");
const { PUBLIC_WARNING } = require("../services/meta");
const pageNumber = (v) => Math.min(500, Math.max(1, parseInt(v, 10) || 1));
const regex = (v) =>
  new RegExp(
    String(v || "")
      .slice(0, 100)
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "i",
  );
function api(cfg, meta, auth) {
  const r = express.Router();
  r.use(auth.requireSession, auth.csrf, (req, res, next) => {
    if (
      ["POST", "PATCH"].includes(req.method) &&
      (!req.body || typeof req.body !== "object" || Array.isArray(req.body))
    )
      bad("Send a JSON object.");
    next();
  });
  const limited = rateLimit({
    windowMs: 60000,
    limit: 20,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: (req) => String(req.session.user),
    message: { error: "Too many Meta requests. Try again in a minute." },
  });
  const user = (req) => req.session.user;
  const answer = (res, extra = {}) => res.json({ ok: true, ...extra });
  async function store(u, token, expected) {
    const p = await meta.identify(token, expected);
    const credential = encrypt(token, cfg.key, `${u}:${p.pageId}`);
    return FacebookPage.findOneAndUpdate(
      { user: u, pageId: p.pageId },
      {
        $set: { ...p, credential, status: "connected", checkedAt: new Date() },
      },
      { new: true, upsert: true, runValidators: true },
    )
      .select("name pageId status checkedAt")
      .lean();
  }
  async function page(req) {
    const p = await FacebookPage.findOne({
      _id: id(req.body.page),
      user: user(req),
      status: "connected",
    }).select("+credential");
    if (!p?.credential)
      throw new HttpError(422, "Connect a Facebook Page first.");
    return p;
  }
  async function usingPage(p, fn) {
    try {
      return await fn(meta.tokenFor(p));
    } catch (e) {
      if (e.code === 190)
        await FacebookPage.updateOne(
          { _id: p._id, credential: p.credential },
          { $set: { status: "invalid", checkedAt: new Date() } },
        );
      throw e;
    }
  }
  async function verify(req) {
    const p = await page(req);
    if (typeof req.body.url !== "string" || req.body.url.length > 2048)
      bad("Enter a valid Facebook post URL.");
    const post = await usingPage(p, (t) => meta.inspect(p, t, req.body.url));
    return { p, post };
  }
  r.get("/dashboard", async (req, res) => res.json(await snapshot(user(req))));
  r.get("/stream", rateLimit({ windowMs: 60000, limit: 15 }), stream);
  r.post("/logout", auth.logout);
  r.post("/pages/token", limited, async (req, res) => {
    const token =
      typeof req.body.token === "string" ? req.body.token.trim() : "";
    if (!/^[A-Za-z0-9._|~-]{16,4096}$/.test(token))
      bad("Enter a valid Page access token.");
    try {
      const p = await store(user(req), token);
      await log(user(req), "success", "Facebook Page access token validated.");
      answer(res, { page: p });
    } catch (e) {
      await log(user(req), "warning", "Facebook Page token validation failed.");
      throw e;
    }
  });
  r.post("/pages/recheck", limited, async (req, res) => {
    const p = await page(req);
    await usingPage(p, (t) => meta.identify(t, p.pageId));
    await FacebookPage.updateOne(
      { _id: p._id, credential: p.credential },
      { $set: { checkedAt: new Date() } },
    );
    await log(user(req), "success", "Facebook Page credential revalidated.");
    answer(res);
  });
  r.post("/pages/disconnect", async (req, res) => {
    const result = await FacebookPage.updateOne(
      { _id: id(req.body.page), user: user(req) },
      { $unset: { credential: 1 }, $set: { status: "disconnected" } },
    );
    if (!result.matchedCount) throw new HttpError(404, "Page not found.");
    await log(user(req), "info", "Page credential removed.");
    answer(res);
  });
  r.post("/oauth/start", limited, async (req, res) => {
    if (!cfg.appId)
      throw new HttpError(
        503,
        "Meta OAuth is not configured. Use a Page token or contact your administrator.",
      );
    const state = random();
    await Session.updateOne(
      { _id: req.session._id },
      {
        $set: { oauthState: state, oauthUntil: new Date(Date.now() + 600000) },
      },
    );
    const url = new URL(`https://www.facebook.com/${cfg.version}/dialog/oauth`);
    url.search = new URLSearchParams({
      client_id: cfg.appId,
      redirect_uri: cfg.redirect,
      response_type: "code",
      scope: "pages_show_list,pages_read_engagement,pages_manage_posts",
      state,
    }).toString();
    answer(res, { url: url.href });
  });
  r.post("/verify", limited, async (req, res) => {
    try {
      const { post } = await verify(req);
      await log(
        user(req),
        post.verified ? "success" : "warning",
        post.verified
          ? "Source post and public visibility verified."
          : "Source audience could not be verified as public.",
      );
      answer(res, { post });
    } catch (e) {
      await log(user(req), "warning", "Source post validation failed.");
      throw e;
    }
  });
  r.post("/jobs", limited, async (req, res) => {
    const runAt =
      req.body.runAt === undefined ? new Date() : date(req.body.runAt);
    const { p, post } = await verify(req);
    if (!post.verified) throw new HttpError(422, PUBLIC_WARNING);
    await settingsFor(user(req));
    const account = await User.findByIdAndUpdate(
      user(req),
      { $inc: { sequence: 1 } },
      { new: true },
    );
    let job;
    try {
      job = await ScheduledPost.create({
        user: user(req),
        page: p._id,
        pageName: p.name,
        sourceId: post.sourceId,
        url: post.url,
        number: account.sequence,
        runAt,
        verification: "public",
      });
    } catch (e) {
      if (e.code === 11000)
        throw new HttpError(
          409,
          "This source already has an active, published, or unresolved operation.",
        );
      throw e;
    }
    await log(
      user(req),
      "info",
      req.body.runAt === undefined
        ? "Publishing operation queued."
        : "Publishing operation scheduled.",
      job.number,
    );
    res.status(201).json({ ok: true, number: job.number });
  });
  r.patch("/jobs/:id", async (req, res) => {
    const j = await ScheduledPost.findOneAndUpdate(
      { _id: id(req.params.id), user: user(req), status: "pending" },
      { $set: { runAt: date(req.body.runAt) } },
    );
    if (!j) throw new HttpError(409, "Only pending schedules can be edited.");
    await log(user(req), "info", "Schedule updated.", j.number);
    answer(res);
  });
  r.delete("/jobs/:id", async (req, res) => {
    const j = await ScheduledPost.findOneAndUpdate(
      { _id: id(req.params.id), user: user(req), status: "pending" },
      { $set: { status: "cancelled", active: false, endedAt: new Date() } },
    );
    if (!j)
      throw new HttpError(409, "Only pending operations can be cancelled.");
    await log(user(req), "warning", "Scheduled operation cancelled.", j.number);
    answer(res);
  });
  r.post("/jobs/:id/delete-post", limited, async (req, res) => {
    const record = await ScheduledPost.findOne({
      _id: id(req.params.id),
      user: user(req),
      status: "success",
      deletionStatus: { $exists: false },
    });
    if (!record?.resultId || req.body.confirm !== record.resultId)
      throw new HttpError(409, "Select the post and confirm its exact ID.");
    const p = await FacebookPage.findOne({
      _id: record.page,
      user: user(req),
      status: "connected",
    }).select("+credential");
    if (!p?.credential)
      throw new HttpError(422, "Reconnect the original Page first.");
    const lock = await ScheduledPost.updateOne(
      { _id: record._id, deletionStatus: { $exists: false } },
      { $set: { deletionStatus: "processing" } },
    );
    if (!lock.modifiedCount)
      throw new HttpError(409, "Deletion is already in progress.");
    try {
      await usingPage(p, async (t) => {
        await meta.identify(t, p.pageId);
        await meta.remove(p, t, record.resultId);
      });
      const deletedAt = new Date();
      await ScheduledPost.updateOne(
        { _id: record._id },
        { $set: { deletedAt, deletionStatus: "deleted" } },
      );
      await PublishedPost.updateOne(
        { job: record._id },
        { $set: { deletedAt } },
      ).catch(() => console.error("Deletion index update failed"));
      await log(
        user(req),
        "success",
        "Facebook publication deleted.",
        record.number,
      );
      answer(res);
    } catch (e) {
      await ScheduledPost.updateOne(
        { _id: record._id },
        e instanceof HttpError && !e.uncertain
          ? { $unset: { deletionStatus: 1 } }
          : { $set: { deletionStatus: "unknown" } },
      );
      await log(
        user(req),
        "error",
        "Facebook post deletion failed or could not be confirmed.",
        record.number,
      );
      throw e;
    }
  });
  r.get("/jobs", async (req, res) => {
    const filter = { user: user(req) };
    const statuses = [
      "pending",
      "processing",
      "success",
      "failed",
      "cancelled",
    ];
    if (statuses.includes(req.query.status)) filter.status = req.query.status;
    if (req.query.q) {
      const q = regex(req.query.q);
      filter.$or = [{ pageName: q }, { url: q }, { resultId: q }];
      if (/^\d{1,9}$/.test(req.query.q))
        filter.$or.push({ number: Number(req.query.q) });
    }
    const n = pageNumber(req.query.page);
    const [items, total] = await Promise.all([
      ScheduledPost.find(filter)
        .sort({ number: req.query.sort === "oldest" ? 1 : -1 })
        .skip((n - 1) * 20)
        .limit(20)
        .lean(),
      ScheduledPost.countDocuments(filter),
    ]);
    res.json({ items, total, page: n });
  });
  r.patch("/settings", async (req, res) => {
    const { speed, interval, retention: hours } = req.body;
    const set = {};
    if (speed !== undefined) {
      if (!["slow", "normal", "fast", "custom"].includes(speed))
        bad("Invalid publishing speed.");
      set.speed = speed;
    }
    if (interval !== undefined) {
      if (!Number.isInteger(interval) || interval < 60 || interval > 86400)
        bad("Use a custom interval from 60 to 86400 seconds.");
      set.interval = interval;
    }
    if (hours !== undefined) {
      if (!retention.includes(hours)) bad("Invalid retention option.");
      set.retention = hours;
    }
    await settingsFor(user(req));
    await ApplicationSettings.updateOne(
      { user: user(req) },
      { $set: set },
      { runValidators: true },
    );
    await log(user(req), "info", "Application settings updated.");
    answer(res);
  });
  r.post("/control/:action", async (req, res) => {
    const a = req.params.action;
    if (!["pause", "resume", "stop"].includes(a))
      throw new HttpError(404, "Unknown control.");
    await settingsFor(user(req));
    await ApplicationSettings.updateOne(
      { user: user(req) },
      { $set: { paused: a !== "resume" } },
    );
    if (a === "stop")
      await ScheduledPost.updateMany(
        { user: user(req), status: "pending" },
        { $set: { status: "cancelled", active: false, endedAt: new Date() } },
      );
    await log(
      user(req),
      a === "resume" ? "info" : "warning",
      a === "stop"
        ? "Queue stopped; pending operations cancelled."
        : a === "pause"
          ? "Queue paused."
          : "Queue resumed.",
    );
    answer(res);
  });
  function logFilter(req) {
    const filter = {};
    if (["info", "success", "warning", "error"].includes(req.query.level))
      filter.level = req.query.level;
    if (req.query.q) filter.message = regex(req.query.q);
    return filter;
  }
  r.get("/logs", async (req, res) =>
    res.json(await logs(user(req), logFilter(req), pageNumber(req.query.page))),
  );
  r.get("/logs/download", async (req, res) => {
    const rows = await ActivityLog.find({ user: user(req), ...logFilter(req) })
      .sort({ createdAt: -1 })
      .limit(10000)
      .select("createdAt level message operation -_id")
      .lean();
    res.attachment("fbpagess-activity.json").json(rows);
  });
  r.delete("/logs", async (req, res) =>
    answer(res, { removed: await clean(user(req), new Date()) }),
  );
  return { router: r, store };
}
module.exports = { api };
