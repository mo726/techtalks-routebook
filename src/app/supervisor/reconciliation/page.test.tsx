import { beforeEach, describe, expect, it, vi } from "vitest";

import SupervisorReconciliationPage from "./page";

const { redirectMock, profileMock } = vi.hoisted(() => ({
  redirectMock: vi.fn((path: string): never => { throw new Error(`redirect:${path}`); }),
  profileMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/current-staff", () => ({ getCurrentStaffProfile: profileMock }));

describe("supervisor reconciliation page authorization", () => {
  beforeEach(() => {
    redirectMock.mockClear();
    profileMock.mockReset();
  });

  it("redirects unauthenticated visitors to login", async () => {
    profileMock.mockResolvedValue(null);
    await expect(SupervisorReconciliationPage({ searchParams: Promise.resolve({}) }))
      .rejects.toThrow("redirect:/login");
    expect(redirectMock).toHaveBeenCalledWith("/login");
  });

  it("redirects inactive staff to login", async () => {
    profileMock.mockResolvedValue({ id: "inactive-supervisor", role: "SUPERVISOR", active: false });
    await expect(SupervisorReconciliationPage({ searchParams: Promise.resolve({}) }))
      .rejects.toThrow("redirect:/login");
    expect(redirectMock).toHaveBeenCalledWith("/login");
  });

  it("denies a driver access to the supervisor closing screen", async () => {
    profileMock.mockResolvedValue({ id: "driver", role: "DRIVER", active: true });
    await expect(SupervisorReconciliationPage({ searchParams: Promise.resolve({}) }))
      .rejects.toThrow("redirect:/");
    expect(redirectMock).toHaveBeenCalledWith("/");
  });

  it("renders the reconciliation navigation destination for an active supervisor", async () => {
    profileMock.mockResolvedValue({ id: "supervisor", role: "SUPERVISOR", active: true });
    const shell = await SupervisorReconciliationPage({
      searchParams: Promise.resolve({ vanDayId: "f1fd4d8c-5936-4ec5-9cc9-8d7906359b3d" }),
    });
    const shellProps = (shell as React.ReactElement<{ activePath: string; children: React.ReactNode }>).props;
    const clientProps = (shellProps.children as React.ReactElement<{ initialVanDayId: string; supervisorId: string }>).props;
    expect(shellProps.activePath).toBe("/supervisor/reconciliation");
    expect(clientProps.initialVanDayId).toBe("f1fd4d8c-5936-4ec5-9cc9-8d7906359b3d");
    expect(clientProps.supervisorId).toBe("supervisor");
    expect((shellProps.children as React.ReactElement).key).toBe("supervisor");
  });

  it("uses the first repeated day query value and leaves selection empty when absent", async () => {
    profileMock.mockResolvedValue({ id: "supervisor", role: "SUPERVISOR", active: true });
    const multiple = await SupervisorReconciliationPage({
      searchParams: Promise.resolve({ vanDayId: ["first", "second"] }),
    });
    const multipleProps = (multiple as React.ReactElement<{ children: React.ReactNode }>).props.children as React.ReactElement<{ initialVanDayId: string; supervisorId: string }>;
    expect(multipleProps.props.initialVanDayId).toBe("first");

    const empty = await SupervisorReconciliationPage({ searchParams: Promise.resolve({}) });
    const emptyProps = (empty as React.ReactElement<{ children: React.ReactNode }>).props.children as React.ReactElement<{ initialVanDayId: string; supervisorId: string }>;
    expect(emptyProps.props.initialVanDayId).toBe("");
  });
});
