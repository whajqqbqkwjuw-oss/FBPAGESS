const c = require("node:crypto");
const scrypt = require("node:util").promisify(c.scrypt);
const random = () => c.randomBytes(32).toString("base64url");
const digest = (value, secret) =>
  c.createHmac("sha256", secret).update(value).digest("hex");
const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  c.timingSafeEqual(Buffer.from(a), Buffer.from(b));
async function hash(password, salt = random()) {
  return `${salt}:${(await scrypt(password, salt, 64)).toString("hex")}`;
}
function encrypt(value, key, context) {
  const iv = c.randomBytes(12);
  const cipher = c.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body]
    .map((x) => x.toString("base64url"))
    .join(".");
}
function decrypt(value, key, context) {
  const [iv, tag, body] = value
    .split(".")
    .map((x) => Buffer.from(x, "base64url"));
  const d = c.createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(Buffer.from(context));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString("utf8");
}
module.exports = { random, digest, equal, hash, encrypt, decrypt };
