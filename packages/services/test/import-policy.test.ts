import { describe, expect, it } from "vitest";

import {
  EVENT_ATTRIBUTE_PATTERN,
  FORBIDDEN_ELEMENTS,
  URL_ATTRIBUTES,
  checkElement,
  classifyUrl,
  localName,
} from "@stackits/services";

describe("localName", () => {
  it("strips a namespace prefix", () => {
    expect(localName("svg:script")).toBe("script");
    expect(localName("xlink:href")).toBe("href");
  });

  it("lower-cases the local name", () => {
    expect(localName("foreignObject")).toBe("foreignobject");
    expect(localName("Script")).toBe("script");
  });

  it("leaves unprefixed names intact apart from casing", () => {
    expect(localName("rect")).toBe("rect");
    expect(localName("")).toBe("");
  });
});

describe("classifyUrl", () => {
  it("accepts empty values and inline fragments", () => {
    expect(classifyUrl("")).toBeNull();
    expect(classifyUrl("   ")).toBeNull();
    expect(classifyUrl("#gradient-1")).toBeNull();
  });

  it("accepts relative references that resolve inside the archive", () => {
    expect(classifyUrl("images/plot.png")).toBeNull();
    expect(classifyUrl("./a/b/c.svg")).toBeNull();
    expect(classifyUrl("../up.svg")).toBeNull();
  });

  it("accepts data: and blob: resources", () => {
    expect(classifyUrl("data:image/png;base64,AAAA")).toBeNull();
    expect(classifyUrl("blob:http://localhost/abc")).toBeNull();
  });

  it("blocks executable schemes", () => {
    expect(classifyUrl("javascript:alert(1)")).toBe("Executable javascript: URLs are blocked");
    expect(classifyUrl("JavaScript:alert(1)")).toBe("Executable javascript: URLs are blocked");
    expect(classifyUrl("vbscript:msgbox")).toBe("Executable vbscript: URLs are blocked");
  });

  it("blocks external network schemes", () => {
    expect(classifyUrl("https://example.org/x.png")).toBe(
      "External https: references are blocked while offline",
    );
    expect(classifyUrl("http://example.org/x.png")).toBe(
      "External http: references are blocked while offline",
    );
    expect(classifyUrl("file:///etc/passwd")).toBe(
      "External file: references are blocked while offline",
    );
  });
});

describe("checkElement", () => {
  it("flags every forbidden element", () => {
    for (const element of Object.keys(FORBIDDEN_ELEMENTS)) {
      const violations = checkElement(element, {});
      expect(violations).toHaveLength(1);
      expect(violations[0]?.kind).toBe("forbidden-element");
      expect(violations[0]?.element).toBe(element.toLowerCase());
      expect(violations[0]?.attribute).toBeNull();
      expect(violations[0]?.reason).toBe(FORBIDDEN_ELEMENTS[element]);
    }
  });

  it("flags namespaced forbidden elements", () => {
    const violations = checkElement("svg:script", {});
    expect(violations.map((violation) => violation.kind)).toContain("forbidden-element");
  });

  it("accepts harmless elements", () => {
    expect(checkElement("rect", { fill: "#ffffff", width: "10" })).toEqual([]);
    expect(checkElement("path", { d: "M0 0 L10 10" })).toEqual([]);
  });

  it("flags inline event handlers", () => {
    const violations = checkElement("rect", { onclick: "steal()" });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe("event-attribute");
    expect(violations[0]?.attribute).toBe("onclick");
  });

  it("matches event attributes case-insensitively", () => {
    const violations = checkElement("svg", { OnLoad: "x()" });
    expect(violations[0]?.kind).toBe("event-attribute");
    expect(violations[0]?.attribute).toBe("onload");
  });

  it("does not also URL-check an event handler attribute", () => {
    const violations = checkElement("rect", { onclick: "javascript:steal()" });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe("event-attribute");
  });

  it("classifies a blocked href as an external reference", () => {
    const violations = checkElement("a", { href: "https://example.org" });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe("external-reference");
    expect(violations[0]?.attribute).toBe("href");
  });

  it("classifies a blocked namespace-qualified href as an external reference", () => {
    const violations = checkElement("image", { "xlink:href": "http://example.org/a.png" });
    const hrefViolation = violations.find((violation) => violation.attribute === "href");
    expect(hrefViolation?.kind).toBe("external-reference");
  });

  it("classifies a blocked src as a javascript URL", () => {
    const violations = checkElement("iframe", { src: "javascript:1" });
    const srcViolation = violations.find((violation) => violation.attribute === "src");
    expect(srcViolation?.kind).toBe("javascript-url");
  });

  it("accepts safe URL values on allowed attributes", () => {
    expect(checkElement("g", { href: "data:image/png;base64,AA" })).toEqual([]);
    expect(checkElement("a", { href: "#anchor" })).toEqual([]);
    expect(checkElement("rect", { fill: "url(#paint)" })).toEqual([]);
  });

  it("reports the element-level violation and attribute-level violations together", () => {
    const violations = checkElement("image", { href: "https://cdn.example/a.png" });
    expect(violations.map((violation) => violation.kind)).toEqual([
      "forbidden-element",
      "external-reference",
    ]);
  });

  it("never throws on hostile input", () => {
    expect(() => checkElement("", {})).not.toThrow();
    expect(() => checkElement("::::", { on: "", href: "\u0000" })).not.toThrow();
  });
});

describe("policy tables", () => {
  it("exposes URL attribute names as bare local names", () => {
    for (const attribute of URL_ATTRIBUTES) {
      expect(attribute).toBe(attribute.toLowerCase());
      expect(attribute).not.toContain(":");
    }
    // `xlink:href` is matched through `localName`, not through a separate list entry.
    expect(URL_ATTRIBUTES).not.toContain("xlink:href");
  });

  it("treats on* prefix matches as handlers, by design", () => {
    expect(EVENT_ATTRIBUTE_PATTERN.test("onclick")).toBe(true);
    expect(EVENT_ATTRIBUTE_PATTERN.test("onerror")).toBe(true);
    expect(EVENT_ATTRIBUTE_PATTERN.test("ONLOAD")).toBe(true);
    // Over-inclusive on purpose (see the constant's doc comment): a false negative costs security.
    expect(EVENT_ATTRIBUTE_PATTERN.test("only")).toBe(true);
    expect(EVENT_ATTRIBUTE_PATTERN.test("on")).toBe(false);
    expect(EVENT_ATTRIBUTE_PATTERN.test("opacity")).toBe(false);
  });
});
