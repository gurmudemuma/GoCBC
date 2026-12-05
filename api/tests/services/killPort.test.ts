import { describe, expect, it } from "@jest/globals";

const { getWindowsListeningPids } = require("../../../scripts/kill-port");

describe("getWindowsListeningPids", () => {
  it("returns unique process IDs listening on the requested port", () => {
    const netstatOutput = [
      "TCP 0.0.0.0:3001 0.0.0.0:0 LISTENING 456",
      "TCP [::]:3001 [::]:0 LISTENING 456",
      "TCP 0.0.0.0:3002 0.0.0.0:0 LISTENING 789",
      "TCP 0.0.0.0:3001 0.0.0.0:0 ESTABLISHED 999",
    ].join("\n");

    expect(getWindowsListeningPids(netstatOutput, 3001)).toEqual([456]);
  });

  it("returns no process IDs when the port has no listener", () => {
    expect(getWindowsListeningPids("", 3001)).toEqual([]);
  });
});
