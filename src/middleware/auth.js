const { Session, User } = require("../models");
const { random, digest, equal, hash } = require("../utils/security");
const { HttpError } = require("../validators");
function auth(cfg) {
  const name = cfg.production ? "__Host-fbp_session" : "fbp_session";
  const nonce = cfg.production ? "__Host-fbp_login" : "fbp_login";
  const options = {
    httpOnly: true,
    secure: cfg.production,
    sameSite: "lax",
    path: "/",
  };
  const cookie = (req, key) =>
    req.headers.cookie
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(`${key}=`))
      ?.slice(key.length + 1);
  const read = async (req, res, next) => {
    const value = cookie(req, name);
    if (value && /^[\w-]{43}$/.test(value))
      req.session = await Session.findOne({
        digest: digest(value, cfg.secret),
        expiresAt: { $gt: new Date() },
      }).lean();
    next();
  };
  const requireSession = (req, res, next) => {
    if (!req.session) throw new HttpError(401, "Sign in to continue.");
    next();
  };
  const csrf = (req, res, next) => {
    if (
      !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
      !equal(req.get("X-CSRF-Token"), req.session.csrf)
    )
      throw new HttpError(
        403,
        "Security token expired. Reload the page and try again.",
      );
    next();
  };
  function loginView(req, res, error, status = 200) {
    const token = random();
    res.cookie(nonce, digest(token, cfg.secret), {
      ...options,
      maxAge: 900000,
    });
    res.status(status).render("login", { token, error });
  }
  async function login(req, res) {
    const { email, password, token } = req.body || {};
    if (
      typeof token !== "string" ||
      !equal(cookie(req, nonce), digest(token, cfg.secret))
    )
      return loginView(
        req,
        res,
        "Sign-in form expired. Please try again.",
        403,
      );
    if (
      typeof email !== "string" ||
      email.length > 254 ||
      typeof password !== "string" ||
      password.length > 256
    )
      return loginView(req, res, "Invalid email or password.", 401);
    const user = await User.findOne({
      email: email.trim().toLowerCase(),
    }).select("+password");
    const candidate = await hash(
      password,
      user?.password.split(":")[0] || "unknown-account-salt",
    );
    if (!user || !equal(candidate, user.password))
      return loginView(req, res, "Invalid email or password.", 401);
    if (req.session) await Session.deleteOne({ _id: req.session._id });
    const value = random(),
      maxAge = 8 * 3600000;
    await Session.create({
      digest: digest(value, cfg.secret),
      user: user._id,
      csrf: random(),
      expiresAt: new Date(Date.now() + maxAge),
    });
    res
      .clearCookie(nonce, options)
      .cookie(name, value, { ...options, maxAge })
      .redirect(303, "/");
  }
  async function logout(req, res) {
    await Session.deleteOne({ _id: req.session._id });
    res.clearCookie(name, options).json({ ok: true });
  }
  return { read, requireSession, csrf, loginView, login, logout };
}
module.exports = { auth };
