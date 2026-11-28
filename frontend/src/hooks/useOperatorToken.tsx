import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

interface OperatorTokenValue {
  token: string | null;
  setToken: (token: string) => void;
  clearToken: () => void;
  tokenDialogOpen: boolean;
  openTokenDialog: () => void;
  closeTokenDialog: () => void;
}

const OperatorTokenContext = createContext<OperatorTokenValue | null>(null);

export function OperatorTokenProvider({ children }: { children: ReactNode }) {
  const [token, setTokenState] = useState<string | null>(null);
  const [tokenDialogOpen, setTokenDialogOpen] = useState(false);
  const value = useMemo(
    () => ({
      token,
      setToken: (next: string) => setTokenState(next.trim() || null),
      clearToken: () => setTokenState(null),
      tokenDialogOpen,
      openTokenDialog: () => setTokenDialogOpen(true),
      closeTokenDialog: () => setTokenDialogOpen(false),
    }),
    [token, tokenDialogOpen],
  );
  return <OperatorTokenContext.Provider value={value}>{children}</OperatorTokenContext.Provider>;
}

export function useOperatorToken(): OperatorTokenValue {
  const value = useContext(OperatorTokenContext);
  if (!value) throw new Error("useOperatorToken must be used inside OperatorTokenProvider");
  return value;
}
