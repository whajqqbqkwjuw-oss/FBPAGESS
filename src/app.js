const express = require("express");
const helmet = require("helmet");
const path = require("node:path");
const mongoose = require("mongoose");
const { rateLimit } = require("express-rate-limit");
const { Session, User } = require("./models");
const { auth } = require("./middleware/auth");
const { api } = require("./routes/api");
const { createMeta } = require("./services/meta");
const { log } = require("./services/activity");
const { HttpError } = require("./validators");
function createApp(
  cfg,
  {
    meta = createMeta(cfg),
    ready = () => mongoose.connection.readyState === 1,
  } = {},
) {
  const app = express();
  app.disable("x-powered-by");
  if (cfg.production) app.set("trust proxy", 1);
  app.set("views", path.join(__dirname, "../views"));
  app.set("view engine", "ejs");
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { upgradeInsecureRequests: cfg.production ? [] : null },
      },
      strictTransportSecurity: cfg.production ? undefined : false,
    }),
  );
  app.use(
    "/assets/icons",
    express.static(
      path.join(__dirname, "../node_modules/lucide-static/icons"),
      { maxAge: "7d" },
    ),
  );
  app.use(express.static(path.join(__dirname, "../public"), { maxAge: "1h" }));
  app.get("/healthz", (req, res) =>
    res
      .status(ready() ? 200 : 503)
      .json({ status: ready() ? "ok" : "unavailable" }),
  );
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (cfg.production && !req.secure)
      return res.status(400).send("HTTPS is required.");
    if (!ready())
      return res
        .status(503)
        .send("Database unavailable. Please try again shortly.");
    next();
  });
  app.use(
    rateLimit({
      windowMs: 60000,
      limit: 300,
      standardHeaders: "draft-7",
      legacyHeaders: false,
      message: { error: "Too many requests. Try again shortly." },
    }),
  );
  app.use(
    express.json({ limit: "16kb" }),
    express.urlencoded({ extended: false, limit: "16kb", parameterLimit: 10 }),
  );
  const security = auth(cfg);
  app.use(security.read);
  app.get("/login", (req, res) =>
    req.session ? res.redirect("/") : security.loginView(req, res),
  );
  app.post(
    "/login",
    rateLimit({ windowMs: 900000, limit: 10, skipSuccessfulRequests: true }),
    security.login,
  );
  const endpoints = api(cfg, meta, security);
  app.use("/api", endpoints.router);
  app.get("/oauth/callback", async (req, res) => {
    if (!req.session) return res.redirect("/login");
    const { state, code } = req.query;
    if (!cfg.appId || typeof state !== "string" || !/^[\w-]{43}$/.test(state))
      return res.redirect("/pages?oauth=failed");
    const claim = await Session.findOneAndUpdate(
      {
        _id: req.session._id,
        oauthState: state,
        oauthUntil: { $gt: new Date() },
      },
      { $unset: { oauthState: 1, oauthUntil: 1 } },
    );
    if (!claim || typeof code !== "string" || code.length > 4000)
      return res.redirect("/pages?oauth=failed");
    let saved = 0;
    try {
      const pages = await meta.oauth(code);
      for (const p of pages.slice(0, 50)) {
        try {
          await endpoints.store(req.session.user, p.access_token, p.id);
          saved++;
        } catch {
          /* individual Pages can be inaccessible */
        }
      }
    } catch {
      /* do not leak OAuth details */
    }
    await log(
      req.session.user,
      saved ? "success" : "warning",
      saved
        ? "Meta OAuth connected authorized Pages."
        : "Meta OAuth did not connect a Page.",
    );
    res.redirect(`/pages?oauth=${saved ? "connected" : "failed"}`);
  });
  app.get(
    [
      "/",
      "/publishing",
      "/pages",
      "/schedules",
      "/logs",
      "/history",
      "/cleanup",
      "/statistics",
      "/settings",
      "/about",
    ],
    async (req, res) => {
      if (!req.session) return res.redirect("/login");
      const user = await User.findById(req.session.user).select("email").lean();
      if (!user) {
        await Session.deleteOne({ _id: req.session._id });
        return res.redirect("/login");
      }
      res.render("dashboard", {
        csrf: req.session.csrf,
        email: user.email,
        initial: req.path,
        oauth: cfg.appId ? true : false,
      });
    },
  );
  app.use((req, res) => res.status(404).json({ error: "Page not found." }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status =
      err instanceof HttpError
        ? err.status
        : err.status === 400
          ? 400
          : err.status === 413
            ? 413
            : 500;
    if (status === 500)
      console.error("Request failed due to an internal error");
    res
      .status(status)
      .json({
        error:
          err instanceof HttpError
            ? err.message
            : status === 500
              ? "Something went wrong. Please try again."
              : "Invalid request body.",
      });
  });
  return app;
}
module.exports = { createApp };
