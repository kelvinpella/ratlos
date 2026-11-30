/**
 * Turns a sender JID into an international phone number.
 * "255754123456@c.us" -> "+255754123456". Hidden-number JIDs (@lid) and
 * anything that is not a plausible number produce null.
 */
export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  if (jid.endsWith('@lid')) return null;

  const digits = (jid.split('@')[0] ?? '').replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 15) return null;
  return `+${digits}`;
}
