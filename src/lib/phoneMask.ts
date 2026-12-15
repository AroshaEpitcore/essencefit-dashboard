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
