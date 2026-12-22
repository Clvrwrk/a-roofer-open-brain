import { describe, expect, it } from "vitest";
import { analyticsEnabled, scrubProperties } from "./product-analytics";

const origin = "https://cc.proexteriorsus.net";

describe("PostHog product analytics", () => {
  it("runs only in a production build on cc.proexteriorsus.net", () => {
    expect(analyticsEnabled("cc.proexteriorsus.net", ["cc.proexteriorsus.net"], true)).toBe(true);
    expect(analyticsEnabled("cc.proexteriorsus.net", ["cc.proexteriorsus.net"], false)).toBe(false);
    expect(analyticsEnabled("127.0.0.1", ["cc.proexteriorsus.net"], true)).toBe(false);
  });

  it("drops query strings, hashes, campaign tags and cross-site referrer paths", () => {
    const out = scrubProperties({
      $current_url: `${origin}/accounting/wip?customer=Pat#row`,
      $pathname: "/accounting/wip?customer=Pat",
      $referrer: "https://mail.example.com/inbox/pat?id=1",
      utm_source: "mail",
      $browser: "Chrome",
    }, origin);
    expect(out).toEqual({
      $current_url: `${origin}/accounting/wip`,
      $pathname: "/accounting/wip",
      $referrer: "https://mail.example.com",
      $browser: "Chrome",
    });
  });
});
