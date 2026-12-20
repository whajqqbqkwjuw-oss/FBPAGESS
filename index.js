const mongoose = require("mongoose");
const { config } = require("./src/config");
const { createApp } = require("./src/app");
const { createMeta } = require("./src/services/meta");
const { startWorker } = require("./src/jobs/worker");
const { closeStreams } = require("./src/realtime");
const models = require("./src/models");
const { hash } = require("./src/utils/security");
async function main() {
  const cfg = config();
  mongoose.set("bufferCommands", false);
  mongoose.connection.on("disconnected", () =>
    console.warn("MongoDB disconnected"),
  );
  mongoose.connection.on("reconnected", () =>
    console.info("MongoDB reconnected"),
  );
  await mongoose.connect(cfg.uri, {
    maxPoolSize: 20,
    serverSelectionTimeoutMS: 10000,
  });
  await Promise.all(Object.values(models).map((model) => model.init()));
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  if (email || password) {
    if (
      !email ||
      !/^\S+@[^\s@]+\.[^\s@]+$/.test(email) ||
      email.length > 254 ||
      !password ||
      password.length < 14 ||
      password.length > 256
    )
      throw Error("Invalid bootstrap admin configuration");
    if (!(await models.User.exists({ email })))
      await models.User.updateOne(
        { email },
        { $setOnInsert: { email, password: await hash(password) } },
        { upsert: true, runValidators: true },
      );
  }
  if (!(await models.User.exists({})))
    throw Error(
      "Create the first administrator using ADMIN_EMAIL and ADMIN_PASSWORD",
    );
  const meta = createMeta(cfg);
  const server = createApp(cfg, { meta }).listen(cfg.port, "0.0.0.0", () =>
    console.info(`fbpagess listening on port ${server.address().port}`),
  );
  const stop = startWorker(meta);
  let shutting = false;
  const shutdown = async () => {
    if (shutting) return;
    shutting = true;
    const hard = setTimeout(() => process.exit(1), 30000).unref();
    closeStreams();
    const closed = new Promise((resolve) => server.close(resolve));
    await Promise.all([closed, stop()]);
    await mongoose.disconnect();
    clearTimeout(hard);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
main().catch((e) => {
  console.error(
    `Startup failed: ${e.message.startsWith("Invalid") || e.message.startsWith("Create the first") || e.message.endsWith("is required") ? e.message : "Check database and environment configuration."}`,
  );
  process.exit(1);
});
