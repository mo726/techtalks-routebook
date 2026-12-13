import { beforeEach, describe, expect, it, vi } from "vitest";
import SupervisorVanDaysPage from "./page";

const { redirectMock, profileMock } = vi.hoisted(() => ({
  redirectMock: vi.fn((path: string): never => { throw new Error(`redirect:${path}`); }),
  profileMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/current-staff", () => ({ getCurrentStaffProfile: profileMock }));

describe("supervisor van-day page authorization", () => {
  beforeEach(() => {
    redirectMock.mockClear();
    profileMock.mockReset();
  });

  it("sends an unauthenticated visitor to login", async () => {
    profileMock.mockResolvedValue(null);
    await expect(SupervisorVanDaysPage()).rejects.toThrow("redirect:/login");
    expect(redirectMock).toHaveBeenCalledWith("/login");
  });

  it("rejects a driver from the supervisor workflow", async () => {
    profileMock.mockResolvedValue({ id: "driver", role: "DRIVER", active: true });
    await expect(SupervisorVanDaysPage()).rejects.toThrow("redirect:/");
    expect(redirectMock).toHaveBeenCalledWith("/");
  });

  it("renders the supervisor shell and supplies the Beirut business date", async () => {
    profileMock.mockResolvedValue({ id: "99999999-9999-4999-8999-999999999999", role: "SUPERVISOR", active: true });
    const shell = await SupervisorVanDaysPage();
    const shellProps = (shell as React.ReactElement<{ activePath: string; children: React.ReactNode }>).props;
    const clientProps = (shellProps.children as React.ReactElement<{ actorId: string; today: string }>).props;
    expect(shellProps.activePath).toBe("/supervisor/van-days");
    expect(clientProps.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(clientProps.actorId).toBe("99999999-9999-4999-8999-999999999999");
  });
});
