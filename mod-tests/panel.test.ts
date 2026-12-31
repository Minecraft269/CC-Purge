import { test, expect } from "claude-code/testing";

const PANE_PROPS = {
  title: "CC-Purge status",
  isFocused: true,
  bodyColumns: 80,
  placement: "inline" as const,
  scroll: { offset: 0, bodyRows: 10 },
  view: {}
};

for (const surface of ["terminal", "desktop"] as const) {
  test(`CC-Purge native status pane renders and exposes buttons on ${surface}`, async ($) => {
    const ui = await $.ui.mount({
      plugin: "cc-purge",
      surface,
      component: "Pane",
      requestId: "cc-purge-status",
      props: PANE_PROPS
    });
    expect(await ui.find({ text: /CC-Purge Mod \d+\.\d+\.\d+/ })).toBeTruthy();
    expect(await ui.find({ type: "Button", key: "refresh" })).toBeTruthy();
    expect(await ui.find({ type: "Button", key: "close" })).toBeTruthy();
    await ui.press({ key: "refresh" });
    await ui.unmount();
  });
}
