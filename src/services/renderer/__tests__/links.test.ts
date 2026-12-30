import { describe, expect, it } from "vitest"

import {
  classifyEmailLink,
  cleanTrackingUrl,
  formatLinkDestination,
  previewLinkDestination,
} from "../links"

describe("cleanTrackingUrl", () => {
  it("strips common click-tracking parameters and keeps real ones", () => {
    const cleaned = cleanTrackingUrl(
      "https://example.com/read?id=42&utm_source=news&utm_medium=email&fbclid=abc&gclid=xyz#top"
    )
    expect(cleaned).toBe("https://example.com/read?id=42#top")
  })

  it("removes every utm_* parameter case-insensitively", () => {
    expect(
      cleanTrackingUrl(
        "https://example.com/?UTM_Campaign=fall&utm_term=x&utm_content=y&keep=1"
      )
    ).toBe("https://example.com/?keep=1")
  })

  it("preserves unsubscribe and view-in-browser links", () => {
    const unsubscribe =
      "https://example.com/unsubscribe?utm_source=mail&token=secret"
    expect(cleanTrackingUrl(unsubscribe)).toBe(unsubscribe)
    const view =
      "https://example.com/view-in-browser?utm_medium=email&id=9"
    expect(cleanTrackingUrl(view)).toBe(view)
    const mailchimp =
      "https://us1.list-manage.com/track/click?u=abc&id=def&e=ghi"
    expect(cleanTrackingUrl(mailchimp)).toBe(mailchimp)
  })

  it("preserves security-wrapper links", () => {
    const wrapped =
      "https://safelinks.protection.outlook.com/?url=https%3A%2F%2Fexample.com&data=abc"
    expect(cleanTrackingUrl(wrapped)).toBe(wrapped)
  })

  it("leaves non-web and unparseable values untouched", () => {
    expect(cleanTrackingUrl("mailto:a@example.com?utm_source=x")).toBe(
      "mailto:a@example.com?utm_source=x"
    )
    expect(cleanTrackingUrl("not a url")).toBe("not a url")
  })
})

describe("classifyEmailLink", () => {
  it("opens clean http(s) links without a warning", () => {
    const result = classifyEmailLink(
      "https://example.com/path?utm_source=news&q=1",
      "Read more"
    )
    expect(result.href).toBe("https://example.com/path?q=1")
    expect(result.display).toBe("example.com/path?q=1")
    expect(result.warning).toBeNull()
  })

  it("does not warn when the text names the same site (with www)", () => {
    expect(
      classifyEmailLink("https://www.example.com/a", "https://example.com/a")
        .warning
    ).toBeNull()
  })

  it("flags anchor text that claims a different site", () => {
    const result = classifyEmailLink(
      "https://evil.example/pay",
      "https://bank.example/login"
    )
    expect(result.warning).toBe("mismatch")
    expect(result.display).toBe("evil.example/pay")
  })

  it("flags nested bare-domain claims too", () => {
    expect(
      classifyEmailLink("https://tracker.example/x", "paypal.com/checkout")
        .warning
    ).toBe("mismatch")
  })

  it("flags credentials embedded in the address and strips them from both display and href", () => {
    const result = classifyEmailLink(
      "https://bank.example@evil.example/login",
      "Open"
    )
    expect(result.warning).toBe("credentials")
    expect(result.display).toBe("evil.example/login")
    expect(result.href).toBe("https://evil.example/login")
  })

  it("flags internationalized (punycode) hosts", () => {
    const result = classifyEmailLink(
      "https://xn--80ak6aa92e.com/login",
      "Account"
    )
    expect(result.warning).toBe("punycode")
    expect(result.display).toBe("xn--80ak6aa92e.com/login")
  })

  it("blocks unsupported schemes and javascript URLs", () => {
    expect(classifyEmailLink("javascript:alert(1)", "click").warning).toBe(
      "unsupported"
    )
    expect(classifyEmailLink("javascript:alert(1)", "click").href).toBe("")
    expect(classifyEmailLink("file:///etc/passwd", "x").warning).toBe(
      "unsupported"
    )
    expect(classifyEmailLink("data:text/html,hi", "x").warning).toBe(
      "unsupported"
    )
  })

  it("allows mailto and tel links and blocks control characters", () => {
    expect(classifyEmailLink("mailto:hi@example.com", "Email us")).toEqual({
      href: "mailto:hi@example.com",
      display: "mailto:hi@example.com",
      warning: null,
    })
    expect(classifyEmailLink("tel:+123456", "Call").warning).toBeNull()
    expect(
      classifyEmailLink("mailto:hi@example.com\r\nBcc:evil@x", "Email").warning
    ).toBe("unsupported")
    expect(classifyEmailLink("tel:+123\x00456", "Call").warning).toBe(
      "unsupported"
    )
  })
})

describe("destination previews", () => {
  it("previews cleaned destinations and omits credentials", () => {
    expect(
      previewLinkDestination(
        "https://user:pass@example.com/a?utm_source=x&b=2"
      )
    ).toBe("example.com/a?b=2")
    expect(previewLinkDestination("javascript:alert(1)")).toBeNull()
  })

  it("truncates long destinations in the middle", () => {
    const long = `https://example.com/${"a".repeat(200)}/end?x=1`
    const formatted = formatLinkDestination(long, 40)
    expect(formatted.length).toBeLessThanOrEqual(40)
    expect(formatted).toContain("…")
    expect(formatted.startsWith("example.com/")).toBe(true)
  })
})
