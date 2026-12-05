import { beforeEach, describe, expect, it, vi } from "vitest";
import SupervisorInvoicePage from "./page";

const { redirectMock, profileMock } = vi.hoisted(() => ({
  redirectMock: vi.fn((path: string): never => { throw new Error(`redirect:${path}`); }),
  profileMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({ redirect: redirectMock }));
vi.mock("@/lib/auth/current-staff", () => ({ getCurrentStaffProfile: profileMock }));

describe("supervisor invoice page authorization", () => {
  beforeEach(() => {
    redirectMock.mockClear();
    profileMock.mockReset();
  });

  it("redirects an unauthenticated visitor to login", async () => {
    profileMock.mockResolvedValue(null);

    await expect(SupervisorInvoicePage({ params: Promise.resolve({ id: "invoice-id" }) }))
      .rejects.toThrow("redirect:/login");
    expect(redirectMock).toHaveBeenCalledWith("/login");
  });

  it("redirects an inactive profile to login", async () => {
    profileMock.mockResolvedValue({ id: "inactive", role: "SUPERVISOR", active: false });

    await expect(SupervisorInvoicePage({ params: Promise.resolve({ id: "invoice-id" }) }))
      .rejects.toThrow("redirect:/login");
    expect(redirectMock).toHaveBeenCalledWith("/login");
  });

  it("rejects a driver from the supervisor screen", async () => {
    profileMock.mockResolvedValue({ id: "driver", role: "DRIVER", active: true });

    await expect(SupervisorInvoicePage({ params: Promise.resolve({ id: "invoice-id" }) }))
      .rejects.toThrow("redirect:/");
    expect(redirectMock).toHaveBeenCalledWith("/");
  });

  it("renders the supervisor shell with the requested invoice ID", async () => {
    profileMock.mockResolvedValue({ id: "supervisor", role: "SUPERVISOR", active: true });

    const page = await SupervisorInvoicePage({
      params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
    });
    const shellProps = (page as React.ReactElement<{ activePath: string; children: React.ReactNode }>).props;
    const clientProps = (shellProps.children as React.ReactElement<{ invoiceId: string; supervisorId: string }>).props;

    expect(shellProps.activePath).toBe("/supervisor/van-days");
    expect(clientProps.invoiceId).toBe("11111111-1111-4111-8111-111111111111");
    expect(clientProps.supervisorId).toBe("supervisor");
  });
});
