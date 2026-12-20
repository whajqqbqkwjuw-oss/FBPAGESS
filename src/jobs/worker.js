const {
  ScheduledPost,
  PublishedPost,
  FacebookPage,
  ApplicationSettings,
} = require("../models");
const { speeds } = require("../config");
const { log, retention } = require("../services/activity");
const { HttpError } = require("../validators");
const { PUBLIC_WARNING } = require("../services/meta");
async function tick(meta) {
  const now = new Date();
  // A timed-out claim is ambiguous. Keep its duplicate guard; never replay a remote write.
  for (const stale of await ScheduledPost.find({
    status: "processing",
    startedAt: { $lt: new Date(+now - 300000) },
  }).limit(50)) {
    if (
      (
        await ScheduledPost.updateOne(
          { _id: stale._id, status: "processing" },
          {
            $set: {
              status: "failed",
              endedAt: now,
              duration: +now - +stale.startedAt,
              error:
                "Interrupted operation. Verify the result on Facebook; it was not retried.",
            },
          },
        )
      ).modifiedCount
    )
      await log(
        stale.user,
        "error",
        "Interrupted operation; check Facebook before taking further action.",
        stale.number,
      );
  }
  const candidates = await ScheduledPost.aggregate([
    { $match: { status: "pending", runAt: { $lte: now } } },
    { $sort: { runAt: 1 } },
    { $group: { _id: "$user", job: { $first: "$$ROOT" } } },
    { $sort: { "job.runAt": 1 } },
    { $limit: 100 },
  ]);
  for (const { job: item } of candidates) {
    const settings = await ApplicationSettings.findOne({ user: item.user });
    if (!settings || settings.paused || settings.nextAt > now) continue;
    const nextAt = new Date(
      +now + (speeds[settings.speed] || settings.interval) * 1000,
    );
    const lock = await ApplicationSettings.updateOne(
      {
        _id: settings._id,
        paused: false,
        $or: [{ nextAt: { $exists: false } }, { nextAt: { $lte: now } }],
      },
      { $set: { nextAt } },
    );
    if (!lock.modifiedCount) continue;
    const job = await ScheduledPost.findOneAndUpdate(
      { _id: item._id, status: "pending", runAt: { $lte: now } },
      { $set: { status: "processing", startedAt: new Date() } },
      { new: true },
    );
    if (!job) continue;
    await log(job.user, "info", "Publishing operation started.", job.number);
    let verified = false,
      attempted = false,
      page;
    try {
      page = await FacebookPage.findOne({
        _id: job.page,
        user: job.user,
        status: "connected",
      }).select("+credential");
      if (!page?.credential)
        throw new HttpError(
          422,
          "Reconnect the selected Page before publishing.",
        );
      const pageLock = await FacebookPage.updateOne(
        {
          _id: page._id,
          status: "connected",
          $or: [{ nextAt: { $exists: false } }, { nextAt: { $lte: now } }],
        },
        { $set: { nextAt } },
      );
      if (!pageLock.modifiedCount) {
        await ScheduledPost.updateOne(
          { _id: job._id, status: "processing" },
          {
            $set: { status: "pending", runAt: nextAt },
            $unset: { startedAt: 1 },
          },
        );
        continue;
      }
      const token = meta.tokenFor(page);
      await meta.identify(token, page.pageId);
      const source = await meta.inspect(page, token, job.url);
      if (!source.verified) throw new HttpError(422, PUBLIC_WARNING);
      verified = true;
      attempted = true;
      const resultId = await meta.publish(page, token, source);
      const endedAt = new Date();
      await ScheduledPost.updateOne(
        { _id: job._id, status: "processing" },
        {
          $set: {
            status: "success",
            endedAt,
            duration: +endedAt - +job.startedAt,
            resultId,
            verification: "public",
          },
        },
      );
      try {
        await PublishedPost.updateOne(
          { job: job._id },
          {
            $setOnInsert: { user: job.user, page: job.page, postId: resultId },
          },
          { upsert: true },
        );
      } catch {
        console.error("Publication index write failed");
      }
      await log(
        job.user,
        "success",
        "Published a link to the source post.",
        job.number,
      );
    } catch (err) {
      if (err.status === 429) {
        const backoff = new Date(Date.now() + 15 * 60000);
        await ApplicationSettings.updateOne(
          { user: job.user },
          { $max: { nextAt: backoff } },
        );
        if (page)
          await FacebookPage.updateOne(
            { _id: page._id },
            { $max: { nextAt: backoff } },
          );
      }
      if (err.code === 190 && page)
        await FacebookPage.updateOne(
          { _id: page._id, credential: page.credential },
          { $set: { status: "invalid" } },
        );
      const endedAt = new Date();
      const error =
        err instanceof HttpError
          ? err.message
          : "Operation could not be completed. Check Facebook before trying again.";
      await ScheduledPost.updateOne(
        { _id: job._id, status: "processing" },
        {
          $set: {
            status: "failed",
            active:
              attempted && (err.uncertain || !(err instanceof HttpError))
                ? true
                : false,
            endedAt,
            duration: +endedAt - +job.startedAt,
            error,
            verification: verified ? "public" : "unverified",
          },
        },
      );
      await log(job.user, "error", error, job.number);
    }
  }
}
function startWorker(meta) {
  let work, cleanup;
  const run = () => {
    if (!work)
      work = tick(meta)
        .catch(() => console.error("Publishing worker unavailable"))
        .finally(() => {
          work = null;
        });
  };
  const tidy = () => {
    if (!cleanup)
      cleanup = retention()
        .catch(() => console.error("Retention worker unavailable"))
        .finally(() => {
          cleanup = null;
        });
  };
  const timer = setInterval(run, 2500),
    sweep = setInterval(tidy, 60000);
  run();
  tidy();
  return async () => {
    clearInterval(timer);
    clearInterval(sweep);
    await Promise.all([work, cleanup]);
  };
}
module.exports = { tick, startWorker };
