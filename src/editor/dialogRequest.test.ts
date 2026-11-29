import { describe, expect, it } from "vitest";
import { dialogRequest } from "./dialogRequest";

describe("a dialog's question (ADR 0513)", () => {
  it("shows the question until the view answers it, then closes", async () => {
    const request = dialogRequest<string, boolean>(false);
    expect(request.current.value).toBeNull();
    const answer = request.ask("Delete?");
    expect(request.current.value).toBe("Delete?");
    request.answer(true);
    expect(request.current.value).toBeNull();
    await expect(answer).resolves.toBe(true);
  });

  it("answers a question a newer one replaces with the dismissed answer", async () => {
    const request = dialogRequest<string, string | null>(null);
    const first = request.ask("first");
    const second = request.ask("second");
    await expect(first).resolves.toBeNull();
    expect(request.current.value).toBe("second");
    request.answer("yes");
    await expect(second).resolves.toBe("yes");
  });

  it("ignores an answer while nothing is asked", () => {
    const request = dialogRequest<string, boolean>(false);
    request.answer(true);
    expect(request.current.value).toBeNull();
  });
});
