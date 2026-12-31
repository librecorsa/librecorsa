/**
 * V4's cars of another rev limiter than their config and their TS model (crates/lc-ai/src/v4_calibration.rs,
 * redline_rpm), for the page's rev lights, shift beep and limiter sound.
 */
export const V4_REDLINE_RPM = {
  // The 1976 car's redline, from Stuttcars; the config has 8400
  "porsche-934-rsr": 7000,
} as const;
