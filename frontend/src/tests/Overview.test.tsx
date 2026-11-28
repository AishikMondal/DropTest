import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Overview } from "../pages/Overview";
import { OperatorTokenProvider } from "../hooks/useOperatorToken";

const services = {
  services: [
    { name: "checkout", description: "Synthetic checkout" },
    { name: "payment", description: "Synthetic payment" },
    { name: "inventory", description: "Synthetic inventory" },
  ],
};

function health(name: string) {
  return {
    service: name,
    status: "ok",
    via_gateway: true,
    gateway_header: "fault-engine",
    gateway_request_id: "req",
  };
}

function response(body: unknown) {
  return { ok: true, status: 200, statusText: "OK", json: async () => body } as Response;
}

function renderOverview() {
  return render(
    <OperatorTokenProvider>
      <MemoryRouter>
        <Overview />
      </MemoryRouter>
    </OperatorTokenProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Overview service health", () => {
  it("loads configured services and their health through the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/services") return response(services);
        const name = url.split("/")[4];
        return response(health(name));
      }),
    );

    renderOverview();

    expect(await screen.findByText("3/3")).toBeInTheDocument();
    expect((await screen.findAllByText("ok")).length).toBeGreaterThanOrEqual(3);
  });

  it("surfaces a failing service instead of showing it healthy", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/services") return response(services);
        if (url.includes("/payment/")) throw new Error("connection refused");
        return response(health(url.split("/")[4]));
      }),
    );

    renderOverview();

    expect(await screen.findByText("unreachable")).toBeInTheDocument();
    expect(await screen.findByText("2/3")).toBeInTheDocument();
  });

  it("reports a service list failure explicitly", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("backend down");
      }),
    );

    renderOverview();

    expect(await screen.findByText(/Could not load services/)).toBeInTheDocument();
  });
});
