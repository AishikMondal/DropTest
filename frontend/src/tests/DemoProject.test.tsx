import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorTokenProvider, useOperatorToken } from "../hooks/useOperatorToken";
import { TokenDialog } from "../components/TokenDialog";
import { DemoProject } from "../pages/DemoProject";

const IMPORTED = {
  id: "imp_demoa",
  project: "DropTest/reviewed-fixture",
  owner: "DropTest",
  repo: "reviewed-fixture",
  sha: "c".repeat(40),
  status: "ready",
  reason: null,
  file_count: 2,
  size_bytes: 1800,
  created_at: "2026-11-29T10:00:00Z",
  source_type: "reviewed_demo",
  revision: "commit-a",
  revision_kind: "source_tree",
};

function response(body: unknown, status = 200) {
  return { ok: status < 400, status, statusText: status < 400 ? "OK" : "Unauthorized", json: async () => body } as Response;
}

function renderDemo() {
  function DemoWithDialog() {
    const { tokenDialogOpen, closeTokenDialog } = useOperatorToken();
    return <><DemoProject /><TokenDialog open={tokenDialogOpen} onClose={closeTokenDialog} /></>;
  }
  return render(
    <OperatorTokenProvider>
      <MemoryRouter initialEntries={["/demo"]}>
        <Routes>
          <Route path="/demo" element={<DemoWithDialog />} />
          <Route path="/experiments/:id" element={<p>Experiment pipeline opened</p>} />
        </Routes>
      </MemoryRouter>
    </OperatorTokenProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Reviewed demo project", () => {
  it("imports the selected fixture revision and runs that imported app with the operator token", async () => {
    const calls: { url: string; method: string; body: unknown; token: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        const token = new Headers(init?.headers).get("X-Operator-Token");
        calls.push({ url, method, body, token });
        if (url === "/api/v1/demo/imports") return response({ ...IMPORTED, revision: body.revision, id: `imp_demo${body.revision.slice(-1)}` }, 201);
        if (url === "/api/v1/experiments") return response({ id: "exp_demo_run", status: "pending" }, 201);
        return response({ detail: "not found" }, 404);
      }),
    );
    renderDemo();

    fireEvent.click(await screen.findByRole("button", { name: /set operator token/i }));
    fireEvent.change(await screen.findByPlaceholderText("X-Operator-Token value"), { target: { value: "demo-operator" } });
    fireEvent.click(screen.getByRole("button", { name: "Save token" }));
    fireEvent.click(screen.getByRole("button", { name: /commit-b/ }));
    fireEvent.click(screen.getByRole("button", { name: /import reviewed revision/i }));
    expect(await screen.findByText(/source tree sha/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /run imported revision/i }));
    expect(await screen.findByText("Experiment pipeline opened")).toBeInTheDocument();

    const importCall = calls.find((call) => call.url === "/api/v1/demo/imports");
    const experimentCall = calls.find((call) => call.url === "/api/v1/experiments");
    expect(importCall?.body).toEqual({ revision: "commit-b" });
    expect(importCall?.token).toBe("demo-operator");
    expect(experimentCall?.body).toMatchObject({ import_id: "imp_demob", target_service: "payment" });
    expect(experimentCall?.token).toBe("demo-operator");
    await waitFor(() => expect(calls.some((call) => call.url === "/api/v1/experiments")).toBe(true));
  });
});