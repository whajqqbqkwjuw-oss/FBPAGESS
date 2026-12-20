require("dotenv").config({ quiet: true });
const production = process.env.NODE_ENV === "production";
const speeds = { slow: 300, normal: 120, fast: 60 };
const retention = [0, 1, 5, 12, 24];
function config() {
  const e = process.env;
  for (const k of ["MONGODB_URI", "TOKEN_ENCRYPTION_KEY", "SESSION_SECRET"])
    if (!e[k]) throw Error(`${k} is required`);
  const key = Buffer.from(e.TOKEN_ENCRYPTION_KEY, "base64");
  if (key.length !== 32 || e.SESSION_SECRET.length < 32)
    throw Error("Invalid encryption key or session secret length");
  const oauth = [e.META_APP_ID, e.META_APP_SECRET, e.META_REDIRECT_URI];
  if (oauth.some(Boolean) && !oauth.every(Boolean))
    throw Error("Configure all three Meta OAuth variables, or none");
  if (oauth.every(Boolean)) {
    const redirect = new URL(e.META_REDIRECT_URI);
    if (
      (production && redirect.protocol !== "https:") ||
      redirect.pathname !== "/oauth/callback" ||
      redirect.search ||
      redirect.hash ||
      redirect.username ||
      redirect.password
    )
      throw Error("Invalid Meta OAuth callback URL");
  }
  const version = e.META_GRAPH_VERSION || "v25.0";
  if (!/^v\d+\.0$/.test(version)) throw Error("Invalid Meta Graph version");
  return {
    production,
    key,
    version,
    port: Number(e.PORT || 10000),
    uri: e.MONGODB_URI,
    secret: e.SESSION_SECRET,
    appId: e.META_APP_ID,
    appSecret: e.META_APP_SECRET,
    redirect: e.META_REDIRECT_URI,
  };
}
module.exports = { config, speeds, retention };
