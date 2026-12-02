import { test, expect } from "bun:test";
import { pollPayment, remainingTime } from "../src/lib/payment-poller";

test("countdown uses a fixed server deadline, never invents or resets expiry", () => {
  expect(remainingTime(undefined)).toBe("");
  expect(remainingTime("invalid")).toBe("");
  expect(
    remainingTime("2026-09-15T05:15:00Z", Date.parse("2026-09-15T05:14:00Z")),
  ).toBe("01:00");
  expect(
    remainingTime("2026-09-15T05:15:00Z", Date.parse("2026-09-15T05:16:00Z")),
  ).toBe("00:00");
});
test("poll uses the actual route and stops on server-confirmed paid", async () => {
  const paths: string[] = [];
  const statuses: string[] = [];
  let done!: () => void;
  const finished = new Promise<void>((resolve) => (done = resolve));
  const stop = pollPayment({
    orderId: "ORD/123",
    intervalMs: 2,
    request: async (path) => {
      paths.push(path);
      return {
        orderId: "ORD/123",
        amount: 150000,
        status: paths.length === 1 ? "pending" : "paid",
      };
    },
    onStatus: (result) => {
      statuses.push(result.status);
      if (result.status === "paid") done();
    },
    onError: () => {
      throw Error("Unexpected error");
    },
  });
  await finished;
  await Bun.sleep(10);
  stop();
  expect(paths).toEqual([
    "/v1/qris/status/ORD%2F123",
    "/v1/qris/status/ORD%2F123",
  ]);
  expect(statuses).toEqual(["pending", "paid"]);
});
test("slow requests never overlap and cleanup discards in-flight results", async () => {
  let resolve!: (value: any) => void;
  let calls = 0;
  let updates = 0;
  const stop = pollPayment({
    orderId: "x",
    intervalMs: 2,
    request: () => {
      calls++;
      return new Promise((r) => (resolve = r));
    },
    onStatus: () => updates++,
    onError: () => {},
  });
  await Bun.sleep(15);
  expect(calls).toBe(1);
  stop();
  resolve({ orderId: "x", amount: 1, status: "paid" });
  await Bun.sleep(5);
  expect(updates).toBe(0);
});
test("network error retries; expiry is determined by server status", async () => {
  let calls = 0;
  let errors = 0;
  let done!: () => void;
  const finished = new Promise<void>((r) => (done = r));
  const stop = pollPayment({
    orderId: "x",
    intervalMs: 2,
    request: async () => {
      if (++calls === 1) throw Error("Offline");
      return { orderId: "x", amount: 1, status: "expired" };
    },
    onStatus: (r) => {
      expect(r.status).toBe("expired");
      done();
    },
    onError: () => errors++,
  });
  await finished;
  await Bun.sleep(10);
  stop();
  expect(calls).toBe(2);
  expect(errors).toBe(1);
});
