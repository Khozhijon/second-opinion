// Turns Clothsy API error codes into advice a shopper can act on.
// Codes come from https://clothsyai.fabricvton.com/docs/api/errors

const ADVICE = {
  PERSON_PHOTO_REJECTED: {
    title: "We couldn't use that photo",
    fix: "Use a clear, full-length photo of just you, facing the camera, in good light.",
    step: "photo",
  },
  IMAGE_REJECTED: {
    title: "That image can't be used",
    fix: "Try a different photo: one person, nothing covering the body, not a screenshot.",
    step: "photo",
  },
  GARMENT_REJECTED: {
    title: "This piece can't be tried on",
    fix: "Pick a different item. Single garments on a plain background work best.",
    step: "rail",
  },
  INVALID_IMAGE_URL: {
    title: "That link won't work",
    fix: "Paste a direct https:// link to the product image (it should end in .jpg or .png).",
    step: "rail",
  },
  IMAGE_DOWNLOAD_FAILED: {
    title: "We couldn't download that product image",
    fix: "The store may block downloads or redirect the link. Save the image and upload it instead.",
    step: "rail",
  },
  UNSUPPORTED_IMAGE: {
    title: "Unsupported image type",
    fix: "Use a JPEG or PNG image.",
    step: "rail",
  },
  IMAGE_TOO_LARGE: {
    title: "That image is too large",
    fix: "Use an image under 6 MB.",
    step: "rail",
  },
  INVALID_IMAGE_ID: {
    title: "Your photo has expired",
    fix: "Photos are kept for 24 hours only. Add your photo again to continue.",
    step: "photo",
  },
  CONSENT_REQUIRED: {
    title: "Consent needed",
    fix: "Confirm that you're an adult and agree to your photo being used for the try-on.",
    step: "photo",
  },
  RATE_LIMITED: {
    title: "Busy fitting room",
    fix: "Lots of try-ons are running right now. We'll retry automatically in a moment.",
    retry: true,
  },
  INSUFFICIENT_CREDITS: {
    title: "The fitting room is out of try-ons",
    fix: "Today's live try-ons are used up. You can still explore the sample looks.",
    step: "samples",
  },
  INTERNAL_ERROR: { title: "Something went wrong", fix: "Try again in a moment.", retry: true },
  START_FAILED: { title: "The try-on didn't start", fix: "No credit was used. Try again.", retry: true },
  UNAVAILABLE: { title: "Try-on is briefly unavailable", fix: "Try again in a minute.", retry: true },
  CONNECTION_ERROR: { title: "Connection problem", fix: "Check your connection and try again.", retry: true },
  VISITOR_LIMIT: {
    title: "That's today's try-ons for this device",
    fix: "To keep the demo free for everyone, each visitor gets a few live try-ons a day. The sample looks are always open.",
    step: "samples",
  },
  UPLOAD_LIMIT: {
    title: "That's a lot of pictures for one day",
    fix: "Uploads are limited each day. The shop pieces and sample looks stay open.",
    step: "samples",
  },
  DAILY_CAP: {
    title: "Today's live try-ons are used up",
    fix: "The free demo has a daily limit so it lasts for everyone. It resets at midnight UTC; the sample looks are always open.",
    step: "samples",
  },
  CREDIT_FLOOR: {
    title: "Live try-ons are paused",
    fix: "The demo is saving its last try-ons for judges. The sample looks show the full experience.",
    step: "samples",
  },
};

export function adviceFor(code, fallbackMessage) {
  const a = ADVICE[code];
  if (a) return { code, ...a };
  return {
    code: code || "UNKNOWN",
    title: "Something went wrong",
    fix: fallbackMessage || "Try again in a moment.",
    retry: true,
  };
}

export const KNOWN_CODES = Object.keys(ADVICE);
