/** Deriva un nombre legible del slug del tenant ("hotel-demo" -> "Hotel Demo"). */
export function nombreDeTenant(slug: string): string {
  return slug
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}
