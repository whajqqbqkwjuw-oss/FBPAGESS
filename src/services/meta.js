const { HttpError, parsePost } = require("../validators");
const { decrypt } = require("../utils/security");
const PUBLIC_WARNING =
  "This post must be PUBLIC before you can continue. Please check its visibility settings and try again.";
class MetaError extends HttpError {
  constructor(code, status, uncertain = false) {
    super(
      status,
      code === 190
        ? "The Page token is invalid or expired. Reconnect the Page."
        : status === 429
          ? "Meta is rate limiting requests. Wait before trying again."
          : status === 503
            ? "Meta could not be reached or returned an uncertain result. Check the Page before retrying."
            : `Meta rejected the request${code ? ` (code ${code})` : ""}. Check Page access and app permissions.`,
    );
    this.code = code;
    this.uncertain = uncertain;
  }
}
function createMeta(cfg, request = fetch) {
  async function graph(path, { token, method = "GET", fields, form } = {}) {
    const url = new URL(`https://graph.facebook.com/${cfg.version}/${path}`);
    if (fields) url.searchParams.set("fields", fields);
    let res, data;
    try {
      res = await request(url, {
        method,
        redirect: "error",
        headers: {
          Accept: "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: form ? new URLSearchParams(form) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      data = await res.json();
    } catch {
      throw new MetaError(null, 503, method !== "GET");
    }
    if (!res.ok || data.error) {
      const code = Number.isSafeInteger(data.error?.code)
        ? data.error.code
        : null;
      const limited =
        res.status === 429 || [4, 17, 32, 613, 80001].includes(code);
      throw new MetaError(
        code,
        limited ? 429 : res.status >= 500 ? 503 : 422,
        res.status >= 500 && method !== "GET",
      );
    }
    return data;
  }
  const accountFields = "id,name,category";
  async function identify(token, expected) {
    const result = await graph("me", { token, fields: accountFields });
    if (
      !/^\d{1,32}$/.test(result.id) ||
      typeof result.category !== "string" ||
      !result.category ||
      typeof result.name !== "string" ||
      !result.name ||
      (expected && expected !== result.id)
    )
      throw new HttpError(
        422,
        "Use a valid Page access token, not a personal access token.",
      );
    return { pageId: result.id, name: result.name.slice(0, 300) };
  }
  async function inspect(page, token, input) {
    const source = parsePost(input, page.pageId);
    const p = await graph(source.sourceId, {
      token,
      fields: "id,from,message,privacy,is_published",
    });
    if (p.id !== source.sourceId || p.from?.id !== page.pageId)
      throw new HttpError(
        422,
        "Meta did not verify ownership of this post by the selected Page.",
      );
    const verified = p.is_published === true && p.privacy?.value === "EVERYONE";
    return {
      ...source,
      verified,
      message: typeof p.message === "string" ? p.message.slice(0, 1600) : "",
      detail: verified
        ? "Meta confirmed a published post with a public audience."
        : PUBLIC_WARNING,
    };
  }
  const tokenFor = (p) =>
    decrypt(p.credential, cfg.key, `${p.user}:${p.pageId}`);
  async function publish(page, token, source) {
    const p = await graph(`${page.pageId}/feed`, {
      method: "POST",
      token,
      form: { link: source.url },
    });
    if (
      typeof p.id !== "string" ||
      !new RegExp(`^${page.pageId}_\\d{1,32}$`).test(p.id)
    )
      throw new MetaError(null, 503, true);
    return p.id;
  }
  async function remove(page, token, postId) {
    if (!new RegExp(`^${page.pageId}_\\d{1,32}$`).test(postId))
      throw new HttpError(422, "Post does not belong to the selected Page.");
    const p = await graph(postId, { token, fields: "id,from" });
    if (p.id !== postId || p.from?.id !== page.pageId)
      throw new HttpError(422, "Meta did not confirm Page ownership.");
    const result = await graph(postId, { token, method: "DELETE" });
    if (result.success !== true) throw new MetaError(null, 503, true);
  }
  async function oauth(code) {
    const result = await graph("oauth/access_token", {
      method: "POST",
      form: {
        client_id: cfg.appId,
        client_secret: cfg.appSecret,
        redirect_uri: cfg.redirect,
        code,
      },
    });
    if (typeof result.access_token !== "string")
      throw new HttpError(422, "Meta did not return an OAuth credential.");
    const pages = await graph("me/accounts", {
      token: result.access_token,
      fields: "id,name,access_token,tasks",
    });
    return (pages.data || []).filter(
      (p) =>
        Array.isArray(p.tasks) &&
        (p.tasks.includes("CREATE_CONTENT") || p.tasks.includes("MANAGE")) &&
        typeof p.access_token === "string",
    );
  }
  return { graph, identify, inspect, tokenFor, publish, remove, oauth };
}
module.exports = { createMeta, MetaError, PUBLIC_WARNING };
