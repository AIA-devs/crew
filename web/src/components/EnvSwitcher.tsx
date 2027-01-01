import { browsingOnly, useEnvironments, type EnvironmentLink } from "../environments.ts";
import { knownServer } from "../transfer.ts";
import { cls } from "../util.ts";

export function EnvSwitcher({ kind, onBrowse }: { kind: "side" | "phone"; onBrowse?: (link: EnvironmentLink) => void }) {
  const links = useEnvironments();
  if (links.length === 0 || browsingOnly) return null;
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
          : onBrowse ? (
              <button type="button" key={link.url} className="env-item" onClick={() => onBrowse(link)}
                disabled={!knownServer(link.url, links)} title={`Browse ${link.name} during the call`}>
                {link.name}
              </button>
            ) : (
              <a key={link.url} className="env-item" href={link.url} title={`Switch to ${link.name}`}>
                {link.name}
              </a>
            ),
      )}
    </nav>
  );
}

export function ServerBrowser({ server, home, hidden, inCall, onBack }: {
  server: EnvironmentLink;
  home: string;
  hidden: boolean;
  inCall: boolean;
  onBack(): void;
}) {
  const url = new URL(server.url);
  url.searchParams.set("crewBrowse", "1");
  return (
    <section className="server-browser" hidden={hidden} aria-label={`Browsing ${server.name}`}>
      <header>
        <button type="button" onClick={onBack}>Back to {home}</button>
        <a href={inCall ? url.href : server.url} target="_blank" rel="noopener noreferrer">Open {server.name} in a new tab</a>
      </header>
      <iframe title={`${server.name} projects`} src={url.href} referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
        allow="microphone 'none'; camera 'none'" />
    </section>
  );
}
