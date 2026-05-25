import { createAsyncLimiter } from "../../src/utils/asyncLimiter.js";

describe("createAsyncLimiter", () => {
  it("runs tasks sequentially when concurrency is 1", async () => {
    const limit = createAsyncLimiter(1);
    let active = 0;
    let maxActive = 0;

    const task = () =>
      limit(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
      });

    await Promise.all([task(), task(), task()]);

    expect(maxActive).toBe(1);
  });

  it("honors higher concurrency", async () => {
    const limit = createAsyncLimiter(2);
    let active = 0;
    let maxActive = 0;

    const task = () =>
      limit(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
      });

    await Promise.all([task(), task(), task(), task()]);

    expect(maxActive).toBe(2);
  });
});
