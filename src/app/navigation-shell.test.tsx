import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUnsavedChanges } from "@/components/unsaved-changes";

const { navigation } = vi.hoisted(() => ({
  navigation: { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() },
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    onNavigate,
    ...props
  }: {
    children: React.ReactNode;
    href: string;
    className?: string;
    "aria-current"?: "page";
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a href={href} {...props} onClick={(event) => {
      onNavigate?.({ preventDefault: () => event.preventDefault() });
      if (!event.defaultPrevented) navigation.push(href);
      event.preventDefault();
    }}>
      {children}
    </a>
  ),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => navigation,
}));

import { RouteBookShell } from "./navigation-shell";

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function DirtyForm({ dirty = true, blocked = false }: { dirty?: boolean; blocked?: boolean }) {
  useUnsavedChanges("test-form", dirty, blocked);
  return <input aria-label="Draft value" readOnly value="raw value" />;
}

describe("RouteBookShell", () => {
  it("shows supervisor navigation only for the supervisor role", () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <p>Workspace content</p>
      </RouteBookShell>,
    );

    const navigation = screen.getByRole("navigation", {
      name: "Primary navigation",
    });

    expect(within(navigation).getByRole("link", { name: "Customers" })).toHaveAttribute(
      "href",
      "/supervisor/customers",
    );
    expect(within(navigation).getByRole("link", { name: "Products" })).toHaveAttribute(
      "href",
      "/supervisor/products",
    );
    expect(within(navigation).getByRole("link", { name: "Van days" })).toBeInTheDocument();
    expect(within(navigation).getByRole("link", { name: "Reconciliation" })).toBeInTheDocument();
    expect(within(navigation).queryByRole("link", { name: "Assigned visits" })).not.toBeInTheDocument();
    expect(screen.getByText("Workspace content")).toBeInTheDocument();
  });

  it("shows driver navigation only for the driver role", () => {
    render(
      <RouteBookShell role="DRIVER">
        <p>Driver workspace</p>
      </RouteBookShell>,
    );

    const navigation = screen.getByRole("navigation", {
      name: "Primary navigation",
    });

    expect(within(navigation).getByRole("link", { name: "Assigned visits" })).toHaveAttribute(
      "href",
      "/driver/visits",
    );
    expect(within(navigation).getByRole("link", { name: "Van stock" })).toBeInTheDocument();
    expect(within(navigation).queryByRole("link", { name: "Customers" })).not.toBeInTheDocument();
    expect(within(navigation).queryByRole("link", { name: "Products" })).not.toBeInTheDocument();
  });

  it("allows clean driver navigation without showing the guard", () => {
    render(
      <RouteBookShell role="DRIVER">
        <p>Driver workspace</p>
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Assigned visits" }));

    expect(navigation.push).toHaveBeenCalledWith("/driver/visits");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("supports opening and closing the responsive navigation", () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <p>Workspace content</p>
      </RouteBookShell>,
    );

    const openButton = screen.getByRole("button", { name: "Open navigation menu" });
    expect(openButton).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(openButton);
    expect(screen.getByRole("button", { name: "Close navigation menu" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "Close navigation menu" }));
    expect(screen.getByRole("button", { name: "Open navigation menu" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  it("closes the mobile menu with Escape and returns focus to the menu button", () => {
    render(
      <RouteBookShell role="DRIVER">
        <p>Workspace content</p>
      </RouteBookShell>,
    );

    const menuButton = screen.getByRole("button", { name: "Open navigation menu" });
    fireEvent.click(menuButton);
    expect(menuButton).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(document, { key: "Escape" });

    expect(menuButton).toHaveAttribute("aria-expanded", "false");
    expect(menuButton).toHaveFocus();
  });

  it("lets the skip link move focus to the main content", () => {
    render(
      <RouteBookShell role="DRIVER">
        <p>Workspace content</p>
      </RouteBookShell>,
    );

    expect(screen.getByRole("main")).toHaveAttribute("tabindex", "-1");
  });

  it("guards primary navigation and restores focus when editing continues", async () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <DirtyForm />
      </RouteBookShell>,
    );
    const productsLink = screen.getByRole("link", { name: "Products" });
    fireEvent.click(productsLink);

    const dialog = await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    expect(screen.getByRole("heading", { name: "Unsaved changes" })).toHaveFocus();
    expect(screen.getByLabelText("Draft value")).toHaveValue("raw value");
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("button", { name: "Discard changes and leave" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(productsLink).toHaveFocus();
    expect(screen.getByLabelText("Draft value")).toHaveValue("raw value");
  });

  it("dismisses the guard with Escape and restores focus to the navigation trigger", async () => {
    render(
      <RouteBookShell role="DRIVER">
        <DirtyForm />
      </RouteBookShell>,
    );
    const visitsLink = screen.getByRole("link", { name: "Assigned visits" });
    fireEvent.click(visitsLink);
    const dialog = await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    fireEvent.keyDown(dialog, { key: "Escape" });

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(visitsLink).toHaveFocus();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("allows the intended navigation only after the supervisor discards changes", async () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <DirtyForm />
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));

    expect(navigation.push).toHaveBeenCalledWith("/supervisor/products");
  });

  it("keeps navigation blocked while a submitted operation is unresolved", async () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <DirtyForm blocked />
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Products" }));

    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stay on this page" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard changes and leave" })).not.toBeInTheDocument();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("does not start sign-out while unsaved changes need a decision", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(
      <RouteBookShell role="SUPERVISOR">
        <DirtyForm />
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("allows driver sign-out when no guard is active", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input) === "/api/csrf") {
        return new Response(JSON.stringify({ token: "csrf-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (String(input) === "/api/auth/sign-out") return new Response(null, { status: 204 });
      throw new Error(`Unexpected request ${String(input)}`);
    });
    render(
      <RouteBookShell role="DRIVER">
        <p>Driver workspace</p>
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith("/login?notice=signed-out"));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
