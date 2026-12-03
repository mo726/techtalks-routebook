import { vi } from "vitest";

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export const customer = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Cedar Market",
  location: "Hamra, Beirut",
  active: true,
  createdAt: "2026-11-24T10:00:00.000Z",
};

export const product = {
  id: "33333333-3333-4333-8333-333333333333",
  name: "Spring water 1.5L",
  unit: "bottle",
  priceCents: "125",
  active: true,
  createdAt: "2026-11-24T10:00:00.000Z",
};

export function listResponse<T>(items: T[], nextCursor: string | null = null) {
  return json({ success: true, data: { items, nextCursor } });
}

export function mockFetch() {
  const fetchMock = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}
