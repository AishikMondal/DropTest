import { Github, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";

/**
 * Shown instead of a fake sign-in when the server has no GitHub App configured.
 */
export function GithubNotice({
  open,
  repository,
  onClose,
}: {
  open: boolean;
  repository?: string;
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const repo = repository?.trim();

  return (
    <div className="lp-scrim" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="gh-notice-title"
        className="lp-notice"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="lp-notice-head">
          <span className="lp-notice-mark" aria-hidden="true">
            <Github size={20} />
          </span>
          <button ref={closeRef} className="lp-icon-button" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <h2 id="gh-notice-title" className="lp-notice-title">
          GitHub sign-in is not connected yet.
        </h2>
        <p className="lp-notice-text">
          This server has no GitHub App configured. Set GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET and GITHUB_APP_SLUG in
          .env and restart the backend. Nothing was sent to GitHub.
          {repo ? ` After that you can pick ${repo} and pin it to a commit.` : ""}
        </p>
        <p className="lp-notice-text">The local sandbox runs the same experiments on three sample services today.</p>
        <div className="lp-notice-actions">
          <Link to="/sandbox" className="lp-button">
            Open the local sandbox
          </Link>
          <button className="lp-text-button" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
