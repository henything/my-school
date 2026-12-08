export function countActiveChildren(children: Array<{ status: string }>) {
  return children.filter((child) => child.status === "ACTIVE").length;
}
