import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OperatorTokenProvider } from "../hooks/useOperatorToken";
import { Workspace } from "../pages/Workspace";

function response(body: unknown, status = 200) {
  return {
    ok: status < 400,
    status,
    statusText: status < 400 ? "OK" : "Error",
    json: async () => body,
  } as Response;
}

const SIGNED_IN = {
  configured: true,
  authenticated: true,
  install_url: "https://github.com/apps/chaospilot/installations/new",
  user: { login: "octo", name: "Octo Cat", avatar_url: null },
};

const REPOS = {
  repositories: [
    { owner: "team", name: "checkout-api", full_name: "team/checkout-api", private: true, default_branch: "main" },
    { owner: "team", name: "notification-service", full_name: "team/notification-service", private: false, default_branch: "main" },
  ],
  count: 2,
};

function renderWorkspace(path = "/workspace") {
  return render(
    <OperatorTokenProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/workspace" element={<Workspace />} />
          <Route path="/" element={<p>landing page</p>} />
          <Route path="/experiments/:id" element={<p>live experiment page</p>} />
        </Routes>
      </MemoryRouter>
    </OperatorTokenProvider>,
  );
}

type Call = { method: string; url: string; body: unknown; headers: Headers };

function stubApi(routes: Record<string, unknown>, calls: string[] = [], detail: Call[] = []) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      detail.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : null, headers: new Headers(init?.headers) });
      const matches = (route: string) => url === route || url.startsWith(`${route}?`);
      const key =
        Object.keys(routes).find((route) => route.startsWith(`${method} `) && matches(route.slice(method.length + 1))) ??
        Object.keys(routes).find((route) => !/^[A-Z]+ /.test(route) && matches(route));
      if (key === undefined) return response({ detail: "not found" }, 404);
      const value = routes[key];
      if (value instanceof Response) return value;
      if (value && typeof value === "object" && typeof (value as Response).json === "function") return value as Response;
      return response(value);
    }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Workspace", () => {
  it("asks to sign in when signed out", async () => {
    stubApi({ "/api/v1/auth/me": { configured: true, authenticated: false, install_url: null, user: null } });
    renderWorkspace();

    const link = await screen.findByRole("link", { name: /sign in with github/i });
    expect(link).toHaveAttribute("href", "/api/v1/auth/github/login");
  });

  it("explains when GitHub is not configured on this server", async () => {
    stubApi({ "/api/v1/auth/me": { configured: false, authenticated: false, install_url: null, user: null } });
    renderWorkspace();

    expect(await screen.findByText(/not configured on this server/i)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /sign in with github/i })).not.toBeInTheDocument();
  });

  it("shows a readable reason when sign-in failed", async () => {
    stubApi({ "/api/v1/auth/me": { configured: true, authenticated: false, install_url: null, user: null } });
    renderWorkspace("/workspace?auth_error=state");

    expect(await screen.findByRole("alert")).toHaveTextContent(/sign-in expired or was started elsewhere/i);
  });

  it("lists repositories, then branches, then resolves the pinned commit", async () => {
    stubApi({
      "/api/v1/auth/me": SIGNED_IN,
      "/api/v1/github/repositories": REPOS,
      "/api/v1/github/repositories/team/checkout-api/branches": {
        owner: "team",
        repo: "checkout-api",
        branches: ["main", "fix/timeout"],
      },
      "/api/v1/github/repositories/team/checkout-api/commits/fix/timeout": {
        owner: "team",
        repo: "checkout-api",
        branch: "fix/timeout",
        sha: "b".repeat(40),
        message: "Add payment timeout",
        committed_at: "2026-11-20T10:00:00Z",
        author: { name: "Octo Cat", login: "octo" },
        checks_available: true,
        checks: [{ name: "tests", status: "completed", conclusion: "success" }],
      },
      "/api/v1/github/repositories/team/checkout-api/commits/main": {
        owner: "team",
        repo: "checkout-api",
        branch: "main",
        sha: "a".repeat(40),
        message: "Initial checkout",
        committed_at: "2026-11-20T10:00:00Z",
        author: { name: "Octo Cat", login: "octo" },
        checks_available: true,
        checks: [{ name: "tests", status: "completed", conclusion: "success" }],
      },
    });
    renderWorkspace();

    expect(await screen.findByText("Octo Cat")).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /team\/checkout-api/ }));

    const branch = await screen.findByLabelText(/branch/i);
    await waitFor(() => expect(screen.getByText("aaaaaaa")).toBeInTheDocument());

    fireEvent.change(branch, { target: { value: "fix/timeout" } });
    expect(await screen.findByText("bbbbbbb")).toBeInTheDocument();
    expect(screen.getByText("Add payment timeout")).toBeInTheDocument();
    expect(screen.getByText("By Octo Cat")).toBeInTheDocument();
    expect(screen.getByText("tests")).toBeInTheDocument();
    expect(screen.getByText("success")).toBeInTheDocument();
  });

  it("filters repositories as you type", async () => {
    const calls: string[] = [];
    stubApi({ "/api/v1/auth/me": SIGNED_IN, "/api/v1/github/repositories": REPOS }, calls);
    renderWorkspace();

    fireEvent.change(await screen.findByLabelText(/search repositories/i), { target: { value: "notif" } });
    await waitFor(() => expect(calls).toContain("GET /api/v1/github/repositories?q=notif"));
  });

  it("offers to install the app when no repositories are visible", async () => {
    stubApi({ "/api/v1/auth/me": SIGNED_IN, "/api/v1/github/repositories": { repositories: [], count: 0 } });
    renderWorkspace();

    const install = await screen.findByRole("link", { name: /choose repositories on github/i });
    expect(install).toHaveAttribute("href", SIGNED_IN.install_url);
  });

  it("signs out", async () => {
    const calls: string[] = [];
    stubApi(
      {
        "/api/v1/auth/me": SIGNED_IN,
        "/api/v1/github/repositories": REPOS,
        "/api/v1/auth/logout": { ok: true, status: 204, statusText: "No Content", json: async () => ({}) } as Response,
      },
      calls,
    );
    renderWorkspace();

    fireEvent.click(await screen.findByRole("button", { name: /sign out/i }));
    await waitFor(() => expect(calls).toContain("POST /api/v1/auth/logout"));
    expect(await screen.findByText("landing page")).toBeInTheDocument();
  });
});

const COMMIT_ROUTES = {
  "/api/v1/auth/me": SIGNED_IN,
  "/api/v1/github/repositories": REPOS,
  "/api/v1/github/repositories/team/checkout-api/branches": { owner: "team", repo: "checkout-api", branches: ["main"] },
  "/api/v1/github/repositories/team/checkout-api/commits/main": {
    owner: "team",
    repo: "checkout-api",
    branch: "main",
    sha: "a".repeat(40),
    message: "Initial checkout",
    committed_at: "2026-11-20T10:00:00Z",
    author: { name: "Octo Cat", login: "octo" },
    checks_available: true,
    checks: [{ name: "tests", status: "completed", conclusion: "success" }],
  },
};

const READY_IMPORT = {
  id: "imp_abc123def456",
  project: "team/checkout-api",
  owner: "team",
  repo: "checkout-api",
  sha: "a".repeat(40),
  status: "ready",
  reason: null,
  file_count: 2,
  size_bytes: 2100,
  created_at: "2026-11-28T15:00:00Z",
};

async function pickCommit() {
  renderWorkspace();
  fireEvent.click(await screen.findByRole("button", { name: /team\/checkout-api/ }));
  await screen.findByText("aaaaaaa");
}

describe("Workspace import and run", () => {
  it("no longer shows the placeholder note", async () => {
    stubApi(COMMIT_ROUTES);
    await pickCommit();
    expect(screen.queryByText(/next V2 module/i)).not.toBeInTheDocument();
  });

  it("asks for consent once, then imports the pinned commit", async () => {
    const detail: Call[] = [];
    let asked = false;
    vi.stubGlobal("fetch", undefined);
    stubApi(
      {
        ...COMMIT_ROUTES,
        "POST /api/v1/imports": {
          ok: false,
          status: 428,
          statusText: "Precondition Required",
          json: async () => {
            asked = true;
            return { detail: { code: "consent_required", message: "Confirm that ChaosPilot may run the code in team/checkout-api." } };
          },
        } as Response,
      },
      [],
      detail,
    );
    await pickCommit();

    fireEvent.click(screen.getByRole("button", { name: /import this commit/i }));
    const box = await screen.findByRole("checkbox", { name: /may run the code in team\/checkout-api/i });
    expect(asked).toBe(true);

    // Second attempt, with consent, succeeds.
    stubApi({ ...COMMIT_ROUTES, "POST /api/v1/imports": READY_IMPORT }, [], detail);
    fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: /import this commit/i }));
    expect(await screen.findByText(/ready to run/i)).toBeInTheDocument();
    const last = detail.filter((item) => item.method === "POST" && item.url === "/api/v1/imports").pop();
    expect(last?.body).toEqual({ owner: "team", repo: "checkout-api", sha: "a".repeat(40), consent: true });
  });

  it("imports without asking when consent was already given", async () => {
    const detail: Call[] = [];
    stubApi({ ...COMMIT_ROUTES, "POST /api/v1/imports": READY_IMPORT }, [], detail);
    await pickCommit();

    fireEvent.click(screen.getByRole("button", { name: /import this commit/i }));
    expect(await screen.findByText(/ready to run/i)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    const call = detail.find((item) => item.method === "POST" && item.url === "/api/v1/imports");
    expect(call?.body).toEqual({ owner: "team", repo: "checkout-api", sha: "a".repeat(40), consent: false });
  });

  it("explains an unsupported commit", async () => {
    stubApi({
      ...COMMIT_ROUTES,
      "POST /api/v1/imports": { ...READY_IMPORT, status: "unsupported", reason: "No main.py at the top of the repository." },
    });
    await pickCommit();

    fireEvent.click(screen.getByRole("button", { name: /import this commit/i }));
    expect(await screen.findByText(/No main.py at the top/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /run experiment/i })).not.toBeInTheDocument();
  });

  it("explains when the user cannot push to the repository", async () => {
    stubApi({
      ...COMMIT_ROUTES,
      "POST /api/v1/imports": response({ detail: "You need push access to team/checkout-api to run its code here." }, 403),
    });
    await pickCommit();

    fireEvent.click(screen.getByRole("button", { name: /import this commit/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/push access/);
  });

  it("runs an experiment on the import with the GitHub session only", async () => {
    const detail: Call[] = [];
    stubApi(
      {
        ...COMMIT_ROUTES,
        "POST /api/v1/imports": READY_IMPORT,
        "POST /api/v1/experiments": { id: "exp_v2run", status: "pending" },
      },
      [],
      detail,
    );
    await pickCommit();
    fireEvent.click(screen.getByRole("button", { name: /import this commit/i }));
    await screen.findByText(/ready to run/i);

    fireEvent.click(screen.getByRole("button", { name: /run experiment/i }));

    expect(await screen.findByText("live experiment page")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("X-Operator-Token value")).not.toBeInTheDocument();
    const call = detail.find((item) => item.method === "POST" && item.url === "/api/v1/experiments");
    expect(call?.headers.get("X-Operator-Token")).toBeNull();
    expect(call?.body).toMatchObject({ import_id: "imp_abc123def456", target_service: "payment", fault_type: "TIMEOUT" });
  });
});

const PLAN_RESPONSE = {
  import_id: "imp_abc123def456",
  discovery: {
    framework: "FastAPI",
    endpoints: [
      { method: "GET", path: "/health" },
      { method: "POST", path: "/api/v1/transactions" },
    ],
    dependencies: ["inventory", "payment"],
    timeouts: "none",
    contract_ok: true,
    contract_problems: [],
  },
  plan: {
    target_service: "inventory",
    fault_type: "UNAVAILABLE",
    duration_seconds: 30,
    max_p95_latency_ms: 1500,
    max_error_rate_pct: 5,
    max_recovery_seconds: 10,
    rationale: "No dependency timeout was found.",
    planner_source: "rules",
    plan_hash: "abc123def456",
  },
  ai_available: true,
};

describe("Workspace advisor", () => {
  async function importReady(routes: Record<string, unknown>, detail: Call[] = [], calls: string[] = []) {
    stubApi({ ...COMMIT_ROUTES, "POST /api/v1/imports": READY_IMPORT, ...routes }, calls, detail);
    await pickCommit();
    fireEvent.click(screen.getByRole("button", { name: /import this commit/i }));
    await screen.findByText(/ready to run/i);
  }

  it("shows what discovery found and fills the form from the suggested plan", async () => {
    await importReady({ "/api/v1/imports/imp_abc123def456/plan": PLAN_RESPONSE });

    expect(await screen.findByText(/No dependency timeout was found/)).toBeInTheDocument();
    expect(screen.getByText("FastAPI")).toBeInTheDocument();
    expect(screen.getByText(/no timeout set/i)).toBeInTheDocument();
    expect(screen.getByLabelText("Break")).toHaveValue("inventory");
    expect(screen.getByLabelText("Fault")).toHaveValue("UNAVAILABLE");
    expect(screen.getByLabelText("Fault duration")).toHaveValue("30");
    expect(screen.getByText(/p95 at most 1500 ms/i)).toBeInTheDocument();
  });

  it("asks Groq only after the user opts in", async () => {
    const calls: string[] = [];
    await importReady({ "/api/v1/imports/imp_abc123def456/plan": PLAN_RESPONSE }, [], calls);
    await screen.findByText(/No dependency timeout was found/);
    expect(calls.some((call) => call.includes("use_ai=true"))).toBe(false);

    fireEvent.click(screen.getByRole("checkbox", { name: /ask ai/i }));
    await waitFor(() => expect(calls).toContain("GET /api/v1/imports/imp_abc123def456/plan?use_ai=true"));
  });

  it("sends the approved plan with the run", async () => {
    const detail: Call[] = [];
    await importReady(
      {
        "/api/v1/imports/imp_abc123def456/plan": PLAN_RESPONSE,
        "POST /api/v1/experiments": { id: "exp_v2run", status: "pending" },
      },
      detail,
    );
    await screen.findByText(/No dependency timeout was found/);

    fireEvent.click(screen.getByRole("button", { name: /run experiment/i }));
    expect(await screen.findByText("live experiment page")).toBeInTheDocument();
    const call = detail.find((item) => item.method === "POST" && item.url === "/api/v1/experiments");
    expect(call?.body).toMatchObject({
      target_service: "inventory",
      fault_type: "UNAVAILABLE",
      duration_seconds: 30,
      plan: { max_p95_latency_ms: 1500, max_error_rate_pct: 5, max_recovery_seconds: 10, target_service: "inventory" },
    });
  });

  it("keeps the plan in step when the user edits the form", async () => {
    const detail: Call[] = [];
    await importReady(
      {
        "/api/v1/imports/imp_abc123def456/plan": PLAN_RESPONSE,
        "POST /api/v1/experiments": { id: "exp_v2run", status: "pending" },
      },
      detail,
    );
    await screen.findByText(/No dependency timeout was found/);
    fireEvent.change(screen.getByLabelText("Fault"), { target: { value: "TIMEOUT" } });

    fireEvent.click(screen.getByRole("button", { name: /run experiment/i }));
    await screen.findByText("live experiment page");
    const call = detail.find((item) => item.method === "POST" && item.url === "/api/v1/experiments");
    expect(call?.body).toMatchObject({ fault_type: "TIMEOUT", plan: { fault_type: "TIMEOUT", planner_source: "rules, edited" } });
  });
});
