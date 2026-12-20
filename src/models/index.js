const m = require("mongoose");
const { Schema } = m;
const ref = (name, required = true) => ({
  type: Schema.Types.ObjectId,
  ref: name,
  required,
});
const owner = () => ref("User");
function model(name, fields, indexes = []) {
  const s = new Schema(fields, { timestamps: true, strict: "throw" });
  for (const [keys, opts] of indexes) s.index(keys, opts);
  return m.model(name, s);
}
const User = model("User", {
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    maxlength: 254,
  },
  password: { type: String, required: true, select: false },
  sequence: { type: Number, default: 0 },
});
const FacebookPage = model(
  "FacebookPage",
  {
    user: owner(),
    pageId: { type: String, required: true, match: /^\d+$/ },
    name: { type: String, required: true, maxlength: 300 },
    credential: { type: String, select: false },
    status: {
      type: String,
      enum: ["connected", "invalid", "disconnected"],
      default: "connected",
    },
    nextAt: Date,
    checkedAt: Date,
  },
  [[{ user: 1, pageId: 1 }, { unique: true }]],
);
const ScheduledPost = model(
  "ScheduledPost",
  {
    user: owner(),
    page: ref("FacebookPage"),
    pageName: { type: String, required: true },
    sourceId: { type: String, required: true },
    url: { type: String, required: true },
    runAt: { type: Date, required: true },
    status: {
      type: String,
      enum: ["pending", "processing", "success", "failed", "cancelled"],
      default: "pending",
    },
    active: { type: Boolean, default: true },
    number: { type: Number, required: true },
    startedAt: Date,
    endedAt: Date,
    deletedAt: Date,
    deletionStatus: {
      type: String,
      enum: ["processing", "deleted", "unknown"],
    },
    error: String,
    resultId: String,
    verification: {
      type: String,
      enum: ["public", "unverified"],
      default: "unverified",
    },
    duration: Number,
  },
  [
    [
      { user: 1, sourceId: 1 },
      { unique: true, partialFilterExpression: { active: true } },
    ],
    [{ status: 1, runAt: 1 }],
    [{ user: 1, number: -1 }, { unique: true }],
  ],
);
const PublishedPost = model("PublishedPost", {
  user: owner(),
  job: { ...ref("ScheduledPost"), unique: true },
  page: ref("FacebookPage"),
  postId: { type: String, required: true },
  deletedAt: Date,
});
const ActivityLog = model(
  "ActivityLog",
  {
    user: owner(),
    level: {
      type: String,
      enum: ["info", "success", "warning", "error"],
      required: true,
    },
    message: { type: String, required: true, maxlength: 500 },
    operation: Number,
  },
  [[{ user: 1, createdAt: -1, _id: -1 }]],
);
const ApplicationSettings = model("ApplicationSettings", {
  user: { ...owner(), unique: true },
  speed: {
    type: String,
    enum: ["slow", "normal", "fast", "custom"],
    default: "normal",
  },
  interval: { type: Number, min: 60, max: 86400, default: 120 },
  retention: { type: Number, enum: [0, 1, 5, 12, 24], default: 0 },
  paused: { type: Boolean, default: false },
  nextAt: Date,
});
const Session = model(
  "Session",
  {
    digest: { type: String, unique: true, required: true },
    user: owner(),
    csrf: { type: String, required: true },
    oauthState: String,
    oauthUntil: Date,
    expiresAt: { type: Date, required: true },
  },
  [[{ expiresAt: 1 }, { expireAfterSeconds: 0 }], [{ user: 1 }]],
);
const CleanupJob = model("CleanupJob", {
  user: { ...owner(), unique: true },
  lastRun: Date,
  removed: { type: Number, default: 0 },
});
module.exports = {
  User,
  FacebookPage,
  ScheduledPost,
  PublishedPost,
  ActivityLog,
  ApplicationSettings,
  Session,
  CleanupJob,
};
