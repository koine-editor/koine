export function shouldCollapseResize(
  rawSize: number,
  minSize: number,
  canCollapse: boolean,
): boolean {
  return canCollapse && Number.isFinite(rawSize) && rawSize < minSize;
}
