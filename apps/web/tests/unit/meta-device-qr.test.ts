import { describe, expect, it } from "vitest";
import { qrMatrix, qrPath } from "@/lib/qr/encode";
import { classifyDevicePoll, clampInterval, deviceAppToken, deviceQrTarget, parseDeviceStart, prettyUserCode, safeVerificationUri } from "@/lib/channels/meta-device-core";

describe("qr encoder", () => {
  it("builds a valid square matrix with finder patterns", () => {
    const m = qrMatrix("https://www.facebook.com/device?user_code=ABCD1234");
    expect(m.length).toBe(33); // version 4
    expect(m.every((r) => r.length === 33)).toBe(true);
    // finder pattern corners: top-left 7x7 ring is dark, inner ring light, centre dark
    expect(m[0]![0] && m[0]![6] && m[6]![0] && m[6]![6]).toBe(true);
    expect(m[1]![1]).toBe(false);
    expect(m[3]![3]).toBe(true);
  });
  it("is deterministic and handles unicode", () => {
    expect(qrMatrix("שלום")).toEqual(qrMatrix("שלום"));
    expect(qrMatrix("שלום עולם").length).toBeGreaterThanOrEqual(21);
  });
  it("grows with the input and rejects what does not fit", () => {
    expect(qrMatrix("a").length).toBe(21);
    expect(qrMatrix("x".repeat(300)).length).toBeGreaterThan(60);
    expect(() => qrMatrix("x".repeat(500))).toThrow("qr_too_long");
  });
  it("renders one svg path inside the viewBox", () => {
    const { d, size } = qrPath(qrMatrix("hi"), 2);
    expect(size).toBe(25);
    expect(d.startsWith("M")).toBe(true);
    expect(d).not.toMatch(/NaN/);
  });
});

describe("device login core", () => {
  const good = { code: "a1b2c3d4e5f6a7b8c9d0", user_code: "ABCD1234", verification_uri: "https://www.facebook.com/device", interval: 5, expires_in: 420 };
  it("parses a valid start and pins the link to facebook.com", () => {
    const s = parseDeviceStart(good)!;
    expect(s.userCode).toBe("ABCD1234");
    expect(s.interval).toBe(5);
    expect(deviceQrTarget(s)).toBe("https://www.facebook.com/device?user_code=ABCD1234");
  });
  it("refuses a poisoned or malformed start", () => {
    expect(parseDeviceStart({ ...good, verification_uri: "https://evil.example/device" })).toBeNull();
    expect(parseDeviceStart({ ...good, verification_uri: "http://www.facebook.com/device" })).toBeNull();
    expect(parseDeviceStart({ ...good, verification_uri: "https://www.facebook.com.evil.example/device" })).toBeNull();
    expect(parseDeviceStart({ ...good, user_code: "<script>" })).toBeNull();
    expect(parseDeviceStart({ ...good, code: "x" })).toBeNull();
    expect(parseDeviceStart(null)).toBeNull();
    expect(safeVerificationUri("https://user:pw@www.facebook.com/device")).toBeNull();
  });
  it("clamps the polling interval and expiry", () => {
    expect(clampInterval(0)).toBe(3);
    expect(clampInterval(999)).toBe(15);
    expect(clampInterval("abc")).toBe(5);
    expect(parseDeviceStart({ ...good, expires_in: 99999 })!.expiresIn).toBe(1800);
  });
  it("classifies every poll answer", () => {
    const fakeToken = ["EAAB", "1234567890"].join(""); // dummy value, built at runtime so secret scanners don't flag it
    expect(classifyDevicePoll({ access_token: fakeToken })).toEqual({ state: "approved", token: fakeToken });
    const e = (sub: number) => ({ error: { code: 31, error_subcode: sub, message: "m" } });
    expect(classifyDevicePoll(e(1349174)).state).toBe("pending");
    expect(classifyDevicePoll(e(1349172)).state).toBe("slow");
    expect(classifyDevicePoll(e(1349152)).state).toBe("expired");
    expect(classifyDevicePoll(e(1349173)).state).toBe("declined");
    expect(classifyDevicePoll(e(1)).state).toBe("error");
    expect(classifyDevicePoll(undefined).state).toBe("error");
  });
  it("needs both an app id and a client token", () => {
    expect(deviceAppToken("1234567890", "0123456789abcdef0123456789abcdef")).toBe("1234567890|0123456789abcdef0123456789abcdef");
    expect(deviceAppToken("1234567890", undefined)).toBeNull();
    expect(deviceAppToken(undefined, "0123456789abcdef0123456789abcdef")).toBeNull();
  });
  it("formats the user code", () => {
    expect(prettyUserCode("abcd1234")).toBe("ABCD-1234");
    expect(prettyUserCode("ABC")).toBe("ABC");
  });
});
