/** A jar's logo, or its initials when it has none. */
import type { Jar } from "@tipjar/core";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");

export function JarLogo({ jar }: { jar: Pick<Jar, "name" | "logoUrl"> }) {
  return jar.logoUrl ? (
    <img className="logo" src={jar.logoUrl} alt="" />
  ) : (
    <div className="logo logo-fallback" aria-hidden="true">
      {initials(jar.name)}
    </div>
  );
}
