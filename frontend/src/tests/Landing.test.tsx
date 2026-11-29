import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Landing } from "../pages/Landing";

function response(body: unknown) {
  return { ok: true, status: 200, statusText: "OK", json: async () => body } as Response;
}

function renderLanding() {
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/sandbox" element={<p>sandbox dashboard</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Landing page", () => {
  it("shows the hero and a GitHub sign-in action", () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ services: [] })));
    renderLanding();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/your code works\.will it survive failure/i);
    expect(screen.getAllByRole("button", { name: /sign in with github/i }).length).toBeGreaterThanOrEqual(1);
  });

  it("does not pretend GitHub sign-in works before the backend supports it", () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ services: [] })));
    renderLanding();

    fireEvent.click(screen.getAllByRole("button", { name: /sign in with github/i })[0]);

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/not connected yet/i)).toBeInTheDocument();
  });

  it("opens the local sandbox dashboard", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => response({ services: [] })));
    renderLanding();

    fireEvent.click(screen.getAllByRole("link", { name: /local sandbox/i })[0]);

    expect(await screen.findByText("sandbox dashboard")).toBeInTheDocument();
  });

  it("shows real sandbox service count from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/services") {
          return response({
            services: [
              { name: "checkout", description: "" },
              { name: "payment", description: "" },
              { name: "inventory", description: "" },
            ],
          });
        }
        return response({ service: url.split("/")[4], status: "ok" });
      }),
    );
    renderLanding();

    expect(await screen.findByText(/3\/3 services healthy/i)).toBeInTheDocument();
  });

  it("says the sandbox is offline when the backend is unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("down");
      }),
    );
    renderLanding();

    expect(await screen.findByText(/sandbox offline/i)).toBeInTheDocument();
  });
});

describe("Landing page with GitHub configured", () => {
  function stubAuth(me: unknown) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/auth/me") return response(me);
        return response({ services: [] });
      }),
    );
  }

  it("signs in through the backend when GitHub is configured", async () => {
    stubAuth({ configured: true, authenticated: false, install_url: null, user: null });
    renderLanding();

    const links = await screen.findAllByRole("link", { name: /sign in with github/i });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "/api/v1/auth/github/login");
    expect(links[1]).toHaveAttribute("href", "/api/v1/auth/github/login");
  });

  it("goes straight to the workspace when already signed in", async () => {
    stubAuth({
      configured: true,
      authenticated: true,
      install_url: null,
      user: { login: "octo", name: "Octo Cat", avatar_url: null },
    });
    renderLanding();

    const links = await screen.findAllByRole("link", { name: /open your workspace/i });
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "/workspace");
    expect(links[1]).toHaveAttribute("href", "/workspace");
  });
});
