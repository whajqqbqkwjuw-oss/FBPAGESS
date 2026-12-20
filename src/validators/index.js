class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const bad = (message) => {
  throw new HttpError(400, message);
};
function parsePost(input, pageId) {
  let u;
  try {
    u = new URL(input);
  } catch {
    bad("Enter a valid Facebook post URL.");
  }
  if (
    u.protocol !== "https:" ||
    !["facebook.com", "www.facebook.com", "m.facebook.com"].includes(
      u.hostname,
    ) ||
    u.username ||
    u.password ||
    u.port ||
    u.hash
  )
    bad("Use a direct HTTPS Facebook post URL.");
  const path = u.pathname.match(/^\/(\d+)\/posts\/(\d+)\/?$/);
  let owner = path?.[1],
    post = path?.[2];
  if (
    !path &&
    /^\/(?:permalink|story)\.php$/.test(u.pathname) &&
    u.searchParams.getAll("id").length === 1 &&
    u.searchParams.getAll("story_fbid").length === 1
  ) {
    owner = u.searchParams.get("id");
    post = u.searchParams.get("story_fbid");
  }
  if (!/^\d{1,32}$/.test(owner) || !/^\d{1,32}$/.test(post))
    bad(
      "Only numeric Page post URLs and numeric permalink URLs are supported.",
    );
  if (owner !== pageId) bad("This URL does not belong to the selected Page.");
  return {
    sourceId: `${owner}_${post}`,
    url: `https://www.facebook.com/${owner}/posts/${post}`,
  };
}
function date(input) {
  if (typeof input !== "string") bad("Choose a valid future date and time.");
  const d = new Date(input);
  if (
    !Number.isFinite(+d) ||
    +d <= Date.now() ||
    +d > Date.now() + 365 * 86400000
  )
    bad("Choose a future date within one year.");
  return d;
}
function id(input) {
  if (typeof input !== "string" || !/^[a-f\d]{24}$/i.test(input))
    bad("Invalid record ID.");
  return input;
}
module.exports = { HttpError, bad, parsePost, date, id };
