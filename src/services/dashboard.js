const m = require("mongoose");
const {
  ScheduledPost,
  FacebookPage,
  ApplicationSettings,
  ActivityLog,
} = require("../models");
async function settingsFor(user) {
  return ApplicationSettings.findOneAndUpdate(
    { user },
    { $setOnInsert: { user } },
    { upsert: true, new: true },
  ).lean();
}
async function logs(user, filter = {}, page = 1) {
  const [items, total] = await Promise.all([
    ActivityLog.find({ user, ...filter })
      .select("level message operation createdAt")
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * 20)
      .limit(20)
      .lean(),
    ActivityLog.countDocuments({ user, ...filter }),
  ]);
  return { items, total, page };
}
async function snapshot(user) {
  const [pages, settings, groups, current, recent, activity] =
    await Promise.all([
      FacebookPage.find({ user })
        .select("name pageId status checkedAt nextAt")
        .sort({ createdAt: -1 })
        .lean(),
      settingsFor(user),
      ScheduledPost.aggregate([
        { $match: { user } },
        {
          $group: {
            _id: "$status",
            count: { $sum: 1 },
            duration: { $sum: "$duration" },
            measured: { $sum: { $cond: [{ $isNumber: "$duration" }, 1, 0] } },
          },
        },
      ]),
      ScheduledPost.findOne({ user, status: "processing" })
        .sort({ number: -1 })
        .select("number startedAt")
        .lean(),
      ScheduledPost.find({ user })
        .sort({ number: -1 })
        .select("number pageName status runAt createdAt")
        .limit(5)
        .lean(),
      logs(user),
    ]);
  const counts = Object.fromEntries(groups.map((g) => [g._id, g.count]));
  const measured = groups.reduce((n, g) => n + g.measured, 0);
  return {
    pages,
    settings,
    counts,
    current,
    recent,
    activity,
    average: measured
      ? groups.reduce((n, g) => n + g.duration, 0) / measured
      : 0,
    database: m.connection.readyState === 1,
  };
}
module.exports = { settingsFor, logs, snapshot };
