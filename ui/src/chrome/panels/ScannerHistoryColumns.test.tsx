// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { makeStores } from "../../data/registry";
import { ScannerHistoryPanel } from "./ScannerHistoryPanel";
import type { PanelProps } from "./registry";

it("hides and restores a Scanner History column from its settings gear", () => {
  const props: PanelProps = {
    config: { id: "history", panelId: "scanner-history", settings: {}, group: null },
    stores: makeStores(), scheduler: {} as never, width: 800, height: 400,
    linkGroups: {} as never,
    commands: { isConnected: () => false, sendCommand: async () => ({ kind: "ack", corrId: "", status: "accepted" }), sendQuery: async () => null },
    onConfigChange: () => {},
  };
  render(<ScannerHistoryPanel {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Scanner History settings" }));
  const volume = screen.getByRole("checkbox", { name: "Session Vol" });
  fireEvent.click(volume);
  expect(screen.queryByRole("columnheader", { name: "Session Vol" })).toBeNull();
  fireEvent.click(volume);
  expect(screen.getByRole("columnheader", { name: "Session Vol" })).toBeTruthy();
});
