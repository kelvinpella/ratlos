/** SUPPLIER_GROUPS entries are either exact group JIDs or exact (case-insensitive) group names. */
export function isMonitoredGroup(
  groupId: string,
  groupName: string | null | undefined,
  allowlist: readonly string[],
): boolean {
  const id = groupId.trim().toLowerCase();
  const name = groupName?.trim().toLowerCase();

  return allowlist.some((entry) => {
    const candidate = entry.trim().toLowerCase();
    if (!candidate) return false;
    if (candidate === id) return true;
    return Boolean(name) && candidate === name;
  });
}
