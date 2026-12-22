export function formatPhone(value: string): string {
  let digits = value.replace(/\D/g, "");

  // If stored as 9 digits without leading 0, prepend it
  if (digits.length === 9 && digits.startsWith("7")) {
    digits = "0" + digits;
  }

  digits = digits.slice(0, 10);

  if (digits.length <= 3) return digits;
  if (digits.length <= 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  return `${digits.slice(0, 3)} ${digits.slice(3, 6)} ${digits.slice(6)}`;
}

export function cleanPhoneInput(value: string): string {
  let digits = value.replace(/\D/g, "");
  // Strip a Sri Lanka country code in whatever form it was pasted
  // (+94 / 94 / 0094 / 00 94) → local 0-prefixed number.
  if (digits.startsWith("0094")) digits = digits.slice(4);
  else if (digits.startsWith("94") && digits.length > 9) digits = digits.slice(2);
  // A 9-digit mobile pasted without its leading 0 (e.g. "762946381",
  // or copied as "76 294 6381") → restore the 0.
  if (digits.length === 9 && digits.startsWith("7")) digits = "0" + digits;
  // Be forgiving: never wipe a paste just because it doesn't start with 0 —
  // prepend one so the number stays visible/editable (formatPhone trims to 10).
  else if (digits.length > 0 && digits[0] !== "0") digits = "0" + digits;
  return digits.slice(0, 10);
}

export function unformatPhone(value: string): string {
  return value.replace(/\D/g, "");
}

/**
 * Canonical phone KEY for identifying a customer across every format they might
 * appear in — a local `0771234567`, a bare `771234567`, a pasted `+94 77 1234567`
 * and a WhatsApp id `94771234567` all collapse to the same 9-digit key
 * (`771234567`). Pure + deterministic so it can run on the server (restriction
 * checks, auto-flagging) and the client alike. Returns "" when there are no
 * usable digits.
 *
 * Why 9 significant digits: Sri Lankan mobiles are `07XXXXXXXX` (10 incl. the
 * trunk 0); dropping the country code and the trunk 0 leaves the 9 digits that
 * uniquely identify the line regardless of how it was entered.
 */
export function normalizePhone(value: string | null | undefined): string {
  if (!value) return "";
  let d = String(value).replace(/\D/g, "");
  if (!d) return "";
  // Strip a Sri Lanka country code in whatever form it was entered/stored.
  if (d.startsWith("0094")) d = d.slice(4);
  // Guard on length so a genuine 9-digit local number is never mistaken for a
  // country code (SL local mobiles start with 7 after the trunk 0, never 94).
  else if (d.startsWith("94") && d.length >= 11) d = d.slice(2);
  // Drop the trunk 0.
  if (d.startsWith("0")) d = d.slice(1);
  // Keep the last 9 significant digits (handles any stray leading prefix).
  if (d.length > 9) d = d.slice(-9);
  return d;
}
