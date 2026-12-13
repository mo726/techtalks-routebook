import "@testing-library/jest-dom/vitest";
import { useLayoutEffect, useRef } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GuardedLink, useUnsavedChanges, useUnsavedNavigation } from "@/components/unsaved-changes";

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

function OperationForm({ dirty, blocked, showTrigger = true, hideTrigger = false, complete = false }: { dirty: boolean; blocked: boolean; showTrigger?: boolean; hideTrigger?: boolean; complete?: boolean }) {
  useUnsavedChanges("operation-form", dirty, blocked);
  const resultRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (complete) resultRef.current?.focus();
  }, [complete]);
  if (complete) return <h1 ref={resultRef} tabIndex={-1}>Operation succeeded</h1>;
  return showTrigger ? <GuardedLink data-testid="operation-trigger" hidden={hideTrigger} href="/supervisor/products">Leave operation page</GuardedLink> : <p>Operation complete</p>;
}

function CancellableOperationForm({ dirty, blocked = false, onNavigate }: { dirty: boolean; blocked?: boolean; onNavigate: (event: { preventDefault: () => void }) => void }) {
  useUnsavedChanges("cancellable-operation", dirty, blocked);
  return <GuardedLink href="/supervisor/products" onNavigate={onNavigate}>Leave operation page</GuardedLink>;
}

function ButtonOperationForm({ dirty, blocked, disabled = false }: { dirty: boolean; blocked: boolean; disabled?: boolean }) {
  const requestLeave = useUnsavedNavigation();
  useUnsavedChanges("button-operation", dirty, blocked);
  return <button disabled={disabled} onClick={(event) => requestLeave(() => navigation.push("/supervisor/products"), event.currentTarget)}>Leave operation page</button>;
}

function MultipleGuardForms({ firstDirty, secondDirty }: { firstDirty: boolean; secondDirty: boolean }) {
  useUnsavedChanges("first-form", firstDirty);
  useUnsavedChanges("second-form", secondDirty);
  return <p>Two forms are mounted</p>;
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

  it("closes the mobile menu only after guarded navigation is confirmed", async () => {
    render(
      <RouteBookShell role="SUPERVISOR">
        <DirtyForm />
      </RouteBookShell>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open navigation menu" }));
    const productsLink = screen.getByRole("link", { name: "Products" });
    fireEvent.click(productsLink);

    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close navigation menu" })).toHaveAttribute("aria-expanded", "true");
    expect(navigation.push).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    expect(screen.getByRole("button", { name: "Close navigation menu" })).toHaveAttribute("aria-expanded", "true");
    expect(navigation.push).not.toHaveBeenCalled();

    fireEvent.click(productsLink);
    await screen.findByRole("alertdialog", { name: "Unsaved changes" });
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));

    expect(navigation.push).toHaveBeenCalledTimes(1);
    expect(navigation.push).toHaveBeenCalledWith("/supervisor/products");
    expect(screen.getByRole("button", { name: "Open navigation menu" })).toHaveAttribute("aria-expanded", "false");
  });

  it("runs the deferred callback once after discard and respects its cancellation", async () => {
    const onNavigate = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <RouteBookShell role="SUPERVISOR">
        <CancellableOperationForm dirty onNavigate={onNavigate} />
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Leave operation page" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(onNavigate).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("preserves onNavigate cancellation for ordinary unguarded links", () => {
    const onNavigate = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <RouteBookShell role="SUPERVISOR">
        <CancellableOperationForm dirty={false} onNavigate={onNavigate} />
      </RouteBookShell>,
    );

    fireEvent.click(screen.getByRole("link", { name: "Leave operation page" }));

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(navigation.push).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("does not run a guarded callback while a submitted operation is blocked", async () => {
    const onNavigate = vi.fn();
    render(
      <RouteBookShell role="SUPERVISOR">
        <CancellableOperationForm blocked dirty onNavigate={onNavigate} />
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Leave operation page" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Stay on this page" }));

    expect(onNavigate).not.toHaveBeenCalled();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("changes a resolved pending warning to an unsaved warning without navigating", async () => {
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty blocked />
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Leave operation page" }));
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty blocked={false} />
      </RouteBookShell>,
    );

    expect(screen.getByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Discard changes and leave" })).toBeInTheDocument();
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(navigation.push).toHaveBeenCalledTimes(1);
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

  it("keeps another registered form protected when one form becomes clean", async () => {
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <MultipleGuardForms firstDirty secondDirty />
      </RouteBookShell>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Products" }));
    expect(await screen.findByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <MultipleGuardForms firstDirty={false} secondDirty />
      </RouteBookShell>,
    );

    expect(screen.getByRole("alertdialog", { name: "Unsaved changes" })).toBeInTheDocument();
    expect(navigation.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes and leave" }));
    expect(navigation.push).toHaveBeenCalledTimes(1);
  });

  it("restores focus to the original trigger when a pending dialog closes automatically", async () => {
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty blocked />
      </RouteBookShell>,
    );
    const trigger = screen.getByRole("link", { name: "Leave operation page" });
    fireEvent.click(trigger);
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty={false} blocked={false} />
      </RouteBookShell>,
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("preserves focus already moved to a successful destination", async () => {
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty blocked />
      </RouteBookShell>,
    );
    const trigger = screen.getByRole("link", { name: "Leave operation page" });
    fireEvent.click(trigger);
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty={false} blocked={false} complete />
      </RouteBookShell>,
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { name: "Operation succeeded" })).toHaveFocus();
    expect(trigger).not.toHaveFocus();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("uses main content as a focus fallback when an automatic closure removes the trigger", async () => {
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty blocked />
      </RouteBookShell>,
    );
    const trigger = screen.getByRole("link", { name: "Leave operation page" });
    fireEvent.click(trigger);
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty={false} blocked={false} showTrigger={false} />
      </RouteBookShell>,
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByRole("main")).toHaveFocus();
    expect(trigger).not.toHaveFocus();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("uses main content as a focus fallback when an automatic closure hides the trigger", async () => {
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty blocked />
      </RouteBookShell>,
    );
    const trigger = screen.getByTestId("operation-trigger");
    fireEvent.click(trigger);
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <OperationForm dirty={false} blocked={false} hideTrigger />
      </RouteBookShell>,
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByRole("main")).toHaveFocus();
    expect(trigger).not.toHaveFocus();
  });

  it("uses main content as a focus fallback when an automatic closure disables the trigger", async () => {
    const view = render(
      <RouteBookShell role="SUPERVISOR">
        <ButtonOperationForm dirty blocked />
      </RouteBookShell>,
    );
    const trigger = screen.getByRole("button", { name: "Leave operation page" });
    fireEvent.click(trigger);
    expect(await screen.findByRole("alertdialog", { name: "Pending change" })).toBeInTheDocument();

    view.rerender(
      <RouteBookShell role="SUPERVISOR">
        <ButtonOperationForm dirty={false} blocked={false} disabled />
      </RouteBookShell>,
    );

    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByRole("main")).toHaveFocus();
    expect(trigger).not.toHaveFocus();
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
