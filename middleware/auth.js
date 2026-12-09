// middleware/auth.js
// ------------------------------------------------------
// Flexago Regular User JWT Authentication
// ------------------------------------------------------

const jwt = require("jsonwebtoken");
const User = require("../models/User");

// Save "last active" at most every 2 minutes per person, without slowing the request.
const ACTIVE_WRITE_EVERY_MS = 2 * 60 * 1000;
function touchLastActive(user) {
  const last = user.lastActiveAt ? new Date(user.lastActiveAt).getTime() : 0;
  if (Date.now() - last < ACTIVE_WRITE_EVERY_MS) return;
  User.updateOne({ _id: user._id }, { $set: { lastActiveAt: new Date() } })
    .catch((error) => console.error("lastActiveAt update failed:", error.message));
}

module.exports = async function auth(
  req,
  res,
  next
) {
  try {
    const authorization =
      req.headers.authorization || "";

    const [scheme, token] =
      authorization.split(" ");

    if (
      scheme !== "Bearer" ||
      !token
    ) {
      return res.status(401).json({
        success: false,
        error: "Authentication required"
      });
    }

    if (!process.env.JWT_SECRET) {
      console.error(
        "JWT_SECRET environment variable is missing"
      );

      return res.status(500).json({
        success: false,
        error:
          "Authentication service is unavailable"
      });
    }

    const decoded =
      jwt.verify(
        token,
        process.env.JWT_SECRET
      );

    const user =
      await User.findById(
        decoded.id
      ).select("-password");

    if (!user) {
      return res.status(401).json({
        success: false,
        error: "User account not found"
      });
    }

    touchLastActive(user);

    req.user = {
      id: user._id.toString(),
      role: user.role,
      user
    };

    return next();
  } catch (error) {
    console.error(
      "User authentication failed:",
      error.message
    );

    return res.status(401).json({
      success: false,
      error:
        "Invalid or expired authentication token"
    });
  }
};