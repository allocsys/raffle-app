import { describe, expect, it } from "vitest";
import { fetchTelegramAvatar, isSafeTelegramFilePath, type AvatarFetch } from "@/lib/avatarProxy";
import { parseFeedQuery } from "@/lib/discovery";

describe("avatar proxy safety", () => {
  it("rejects traversal / absolute / host file paths", () => {
    expect(isSafeTelegramFilePath("photos/file_1.jpg")).toBe(true);
    expect(isSafeTelegramFilePath("../secret")).toBe(false);
    expect(isSafeTelegramFilePath("https://evil.example/x.jpg")).toBe(false);
    expect(isSafeTelegramFilePath("/etc/passwd")).toBe(false);
    expect(isSafeTelegramFilePath("photos/../../x")).toBe(false);
  });

  it("never returns token-bearing URLs and rejects non-image payloads", async () => {
    const fetchFn: AvatarFetch = async (url) => {
      if (url.endsWith("/getFile")) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => "application/json" },
          json: async () => ({ ok: true, result: { file_path: "photos/file_1.jpg" } }),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      expect(url.startsWith("https://api.telegram.org/file/bot")).toBe(true);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "text/html" },
        json: async () => ({}),
        arrayBuffer: async () => new TextEncoder().encode("<html>").buffer as ArrayBuffer,
      };
    };
    expect(await fetchTelegramAvatar("123:secret", "fid", fetchFn)).toBeNull();
  });
});

describe("feed sponsored filter parsing", () => {
  const q = (o: Record<string, string>) => (k: string) => o[k];
  it("parses sponsored=1/0 and rejects junk", () => {
    const one = parseFeedQuery(q({ sponsored: "1" }));
    expect(one.ok && one.value.sponsored).toBe(true);
    const zero = parseFeedQuery(q({ sponsored: "0" }));
    expect(zero.ok && zero.value.sponsored).toBe(false);
    const none = parseFeedQuery(q({}));
    expect(none.ok && none.value.sponsored).toBeNull();
    expect(parseFeedQuery(q({ sponsored: "yes" })).ok).toBe(false);
  });
});
