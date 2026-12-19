// ------------------------------------------------------
// Flexagoo User Schema (CommonJS)
// Secure, scalable, compliance‑ready + JWT + Hashing
// ------------------------------------------------------

const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const UserSchema = new mongoose.Schema(
  {
    firstName: {
      type: String,
      required: true,
      trim: true,
    },

    lastName: {
      type: String,
      required: true,
      trim: true,
    },

    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },

    password: {
      type: String,
      required: true,
      minlength: 8,
      select: false,
    },

    role: {
      type: String,
      enum: ["sender", "traveler", "admin"],
      default: "sender",
    },

    phone: {
      type: String,
      required: false,
    },

    // ============================================================
    // ACCOUNT IDENTITY
    // ============================================================

    dob: { type: String },
    address: { type: String },
    city: { type: String },
    state: { type: String },
    zipcode: { type: String },
    country: { type: String },

    // ============================================================
    // DISPLAY PAYOUT METHOD (NON-SENSITIVE)
    // ============================================================

    payoutMethod: {
      type: {
        type: String,
        enum: ["bank", "card"],
        default: null,
      },

      accountName: {
        type: String,
        default: null,
      },

      last4: {
        type: String,
        default: null,
      },

      updatedAt: {
        type: Date,
        default: null,
      },
    },

    // ============================================================
    // STRIPE CUSTOMER + PAYMENT METHOD
    // ============================================================

    stripeCustomerId: {
      type: String,
      default: null,
    },

    defaultPaymentMethodId: {
      type: String,
      default: null,
    },

    paymentMethodBrand: {
      type: String,
      default: null,
    },

    paymentMethodLast4: {
      type: String,
      default: null,
    },

    // ============================================================
    // KYC
    // ============================================================

    kycVerified: {
      type: Boolean,
      default: false,
    },

    emailVerified: { type: Boolean, default: false },
    // Launch announcement emails (account emails are always sent)
    marketingOptOut: { type: Boolean, default: false },
    launchEmailSentAt: { type: Date },
    phoneVerified: { type: Boolean, default: false },
    identityVerified: { type: Boolean, default: false },

    // Referrals and rewards. Credit comes off future deliveries.
    referralCode: { type: String, unique: true, sparse: true, uppercase: true, trim: true },
    referredBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    creditBalance: { type: Number, default: 0, min: 0 },

    // Everyone needs a clear background check to use the app.
    background_status: {
      type: String,
      enum: [
        "not_started", "invited", "pending", "clear", "consider", "suspended",
        "canceled", "disputed", "pre_adverse_action", "post_adverse_action"
      ],
      default: "not_started"
    },
    background_completed_at: { type: Date, default: null },
    checkr_candidate_id: { type: String, default: null },
    checkr_invitation_url: { type: String, default: null },
    checkr_report_id: { type: String, default: null },
    identityVerifiedAt: { type: Date, default: null },
    stripeIdentitySessionId: { type: String, default: null },

    photoUrl: { type: String, default: null },

    kyc: {
      ssnLast4: { type: String },
      dob: { type: Date },
      idFrontUrl: { type: String },
      idBackUrl: { type: String },
      verified: { type: Boolean, default: false },
      verifiedAt: { type: Date },
    },

    // When the person last used the app (any signed-in request). Shown in the admin dashboard.
    lastActiveAt: { type: Date },

    resetToken: String,
    resetTokenExpire: Date,
  },
  { timestamps: true }
);

// ------------------------------------------------------
// Password Hashing Middleware
// ------------------------------------------------------

UserSchema.pre("save", async function (next) {
  if (!this.isModified("password")) return next();

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);

  next();
});

// ------------------------------------------------------
// Password Match Method
// ------------------------------------------------------

UserSchema.methods.matchPassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model("User", UserSchema);
