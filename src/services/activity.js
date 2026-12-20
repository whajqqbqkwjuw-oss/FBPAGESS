const {
  ActivityLog,
  ApplicationSettings,
  CleanupJob,
  Session,
} = require("../models");
async function log(user, level, message, operation) {
  try {
    await ActivityLog.create({ user, level, message, operation });
  } catch {
    console.error("Activity log write failed");
  }
}
async function clean(user, before) {
  const result = await ActivityLog.deleteMany({
    user,
    createdAt: { $lte: before },
  });
  await CleanupJob.updateOne(
    { user },
    { $set: { lastRun: new Date() }, $inc: { removed: result.deletedCount } },
    { upsert: true },
  );
  return result.deletedCount;
}
async function retention() {
  await Session.updateMany(
    { oauthUntil: { $lte: new Date() } },
    { $unset: { oauthState: 1, oauthUntil: 1 } },
  );
  for await (const settings of ApplicationSettings.find({
    retention: { $gt: 0 },
  }).cursor())
    await clean(
      settings.user,
      new Date(Date.now() - settings.retention * 3600000),
    );
}
module.exports = { log, clean, retention };
