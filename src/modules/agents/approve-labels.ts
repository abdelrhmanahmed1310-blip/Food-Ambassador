/** The approve button's wording per proposal kind (agents.* keys), shared by the inbox and notifications (ADR-247). */
export const APPROVE_LABEL = {
  PURCHASE_ORDER: "approveSubmit",
  REORDER: "approveDraft",
  CREDIT_REQUEST: "approveCredit",
  RAISE_NC: "approveNc",
  PRICE_CHANGE: "approvePrice",
  RECIPE_CHANGE: "approveRecipe",
  TRANSFER: "approveTransfer",
  ROSTER_REVIEW: "approveRosterReview",
  SUPPLIER_SWITCH: "approveSupplierSwitch",
  WIN_BACK_CAMPAIGN: "approveWinBack",
  PAYOUT_CLAIM: "approvePayoutClaim",
  RELABEL: "approveRelabel",
  FOLLOW_UP: "approveFollowUp",
  HOLD_TILL: "approveHoldTill",
  DATA_FIX: "approveDataFix",
} as const;
