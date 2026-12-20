const { Session } = require("../models");
const { snapshot } = require("../services/dashboard");
const connections = new Set();
function stream(req, res) {
  res
    .set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    })
    .flushHeaders();
  const close = () => res.end();
  connections.add(close);
  let busy = false,
    last = "",
    closed = false;
  const timer = setInterval(send, 3000);
  res.on("close", () => {
    closed = true;
    clearInterval(timer);
    connections.delete(close);
  });
  async function send() {
    if (busy || closed) return;
    busy = true;
    try {
      if (
        !(await Session.exists({
          _id: req.session._id,
          expiresAt: { $gt: new Date() },
        }))
      ) {
        res.write("event: expired\ndata: {}\n\n");
        return close();
      }
      const data = JSON.stringify(await snapshot(req.session.user));
      if (closed) return;
      if (res.writableLength > 256000) return close();
      if (data !== last) {
        res.write(`event: dashboard\ndata: ${data}\n\n`);
        last = data;
      } else res.write(": heartbeat\n\n");
    } catch {
      if (!closed) res.write("event: degraded\ndata: {}\n\n");
    } finally {
      busy = false;
    }
  }
  send();
}
module.exports = {
  stream,
  closeStreams: () => {
    for (const close of connections) close();
  },
};
