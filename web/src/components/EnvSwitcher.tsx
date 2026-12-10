import { useEnvironments } from "../environments.ts";
import { cls } from "../util.ts";

export function EnvSwitcher({ kind }: { kind: "side" | "phone" }) {
  const links = useEnvironments();
  if (links.length === 0) return null;
  return (
    <nav className={cls("env-switch", `env-switch-${kind}`)} aria-label="Environment">
      {links.map((link) =>
        link.current
          ? (
              <span key={link.url} className="env-item is-on" aria-current="page">
                <span className="env-dot" aria-hidden="true" />
                {link.name}
              </span>
            )
          : (
              <a key={link.url} className="env-item" href={link.url} title={`Switch to ${link.name}`}>
                {link.name}
              </a>
            ),
      )}
    </nav>
  );
}
