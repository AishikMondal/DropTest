import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { TokenDialog } from "../components/TokenDialog";
import { OperatorTokenProvider, useOperatorToken } from "../hooks/useOperatorToken";

function Harness() {
  const { token, tokenDialogOpen, openTokenDialog, closeTokenDialog } = useOperatorToken();
  return (
    <div>
      <p>token: {token ?? "none"}</p>
      <button onClick={openTokenDialog}>open</button>
      <TokenDialog open={tokenDialogOpen} onClose={closeTokenDialog} />
    </div>
  );
}

function renderHarness() {
  render(
    <OperatorTokenProvider>
      <Harness />
    </OperatorTokenProvider>,
  );
}

describe("operator token entry", () => {
  it("keeps the token in memory and trims input", () => {
    renderHarness();

    fireEvent.click(screen.getByRole("button", { name: "open" }));
    fireEvent.change(screen.getByPlaceholderText("X-Operator-Token value"), {
      target: { value: "  secret-token  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));

    expect(screen.getByText("token: secret-token")).toBeInTheDocument();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it("refuses an empty token", () => {
    renderHarness();

    fireEvent.click(screen.getByRole("button", { name: "open" }));
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));

    expect(screen.getByText(/Enter the operator token/)).toBeInTheDocument();
    expect(screen.getByText("token: none")).toBeInTheDocument();
  });
});
