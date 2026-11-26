import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { BoardCaptions } from "./BoardCaptions";

afterEach(cleanup);

it("shows the service name inline and keeps its highlight when the caption grows", () => {
  const mentions = [{ start: 7, end: 11, name: "Oracle AI Data Platform" }];
  const { rerender } = render(<BoardCaptions text="Agrega AIDP" mentions={mentions} />);
  const caption = screen.getByRole("region", { name: "Live captions" });
  const mark = within(caption).getByText("Oracle AI Data Platform");
  expect(mark.tagName).toBe("MARK");
  expect(caption.textContent).toBe("Agrega Oracle AI Data Platform");

  rerender(<BoardCaptions text="Agrega AIDP en Chicago" mentions={mentions} />);
  expect(caption.textContent).toBe("Agrega Oracle AI Data Platform en Chicago");
  expect(within(caption).getByText("Oracle AI Data Platform")).toBe(mark);
});
