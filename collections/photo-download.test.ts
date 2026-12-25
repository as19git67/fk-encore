import { describe, it, expect } from "vitest";
import { downloadIds, MAX_DOWNLOAD_PHOTOS } from "./photo-download";

describe("downloadIds", () => {
  it("takes unique positive ids in their order, at most the cap", () => {
    expect(downloadIds({ ids: [9, 3, 9, -1, "27", 0, 1.5] })).toEqual([9, 3, 27]);
    const many = Array.from({ length: MAX_DOWNLOAD_PHOTOS + 10 }, (_, i) => i + 1);
    expect(downloadIds({ ids: many })).toHaveLength(MAX_DOWNLOAD_PHOTOS);
  });

  it("refuses a body without ids", () => {
    expect(() => downloadIds({})).toThrow("ids must be a list");
    expect(() => downloadIds({ ids: [0, -2] })).toThrow("no photo ids");
    expect(() => downloadIds(null)).toThrow("ids must be a list");
  });
});
