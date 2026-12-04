// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../i18n";
import { TooltipProvider } from "../../components";
import { updateCheck, updateInstall } from "../../core";
import { UpdateNotice } from "./About";
import { checkForUpdate } from "./update";

vi.mock("../../core", () => ({
  updateCheck: vi.fn(),
  updateInstall: vi.fn(() => new Promise(() => undefined)),
}));

afterEach(cleanup);

const renderNotice = () =>
  render(
    <TooltipProvider>
      <UpdateNotice />
    </TooltipProvider>,
  );

describe("startup update check", () => {
  it("stays invisible when the update server is unreachable", async () => {
    vi.mocked(updateCheck).mockRejectedValueOnce(new Error("offline"));
    renderNotice();
    await act(() => checkForUpdate({ silent: true }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays invisible when no update exists", async () => {
    vi.mocked(updateCheck).mockResolvedValueOnce(null);
    renderNotice();
    await act(() => checkForUpdate({ silent: true }));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("offers install and restart when an update is found", async () => {
    vi.mocked(updateCheck).mockResolvedValueOnce({ version: "9.9.9", notes: null, date: null });
    renderNotice();
    await act(() => checkForUpdate({ silent: true }));
    fireEvent.click(screen.getByRole("button", { name: "Install and restart" }));
    expect(updateInstall).toHaveBeenCalledOnce();
    expect(screen.getByRole("button").getAttribute("aria-busy")).toBe("true");
  });
});
