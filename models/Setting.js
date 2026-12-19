// models/Setting.js
// Small key/value settings the admin can change without a redeploy,
// such as the public launch date.
const mongoose = require("mongoose");

const settingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true, maxlength: 60 },
    value: { type: mongoose.Schema.Types.Mixed }
  },
  { timestamps: true }
);

module.exports = mongoose.model("Setting", settingSchema);
