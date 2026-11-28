import { KeyRound, X } from "lucide-react";
import { useState } from "react";
import { useOperatorToken } from "../hooks/useOperatorToken";

export function TokenDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { token, setToken, clearToken } = useOperatorToken();
  const [value, setValue] = useState(token ?? "");
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-2xl border border-line bg-panel p-6 shadow-2xl">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <span className="rounded-lg bg-violet-500/15 p-2 text-violet-300">
              <KeyRound size={18} />
            </span>
            <div>
              <h2 className="text-base font-semibold text-slate-100">Operator token</h2>
              <p className="text-xs text-slate-500">Required for experiment control</p>
            </div>
          </div>
          <button onClick={onClose} className="rounded p-1 text-slate-500 hover:bg-raised hover:text-slate-300" aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <form
          className="mt-5 space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!value.trim()) {
              setError("Enter the operator token from your local .env file.");
              return;
            }
            setToken(value);
            setError(null);
            onClose();
          }}
        >
          <input
            type="password"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="X-Operator-Token value"
            autoFocus
            className="w-full rounded-lg border border-line bg-ink px-3 py-2 text-sm text-slate-100 outline-none focus:border-violet-500"
          />
          {error ? <p className="text-xs text-red-300">{error}</p> : null}
          <p className="text-xs text-slate-500">
            Kept in browser memory only — never localStorage, never bundled. It is lost on refresh.
          </p>
          <div className="flex items-center justify-between pt-1">
            <button
              type="button"
              onClick={() => {
                clearToken();
                setValue("");
              }}
              className="text-xs text-slate-500 hover:text-slate-300"
            >
              Clear token
            </button>
            <button
              type="submit"
              className="rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-500"
            >
              Save token
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
