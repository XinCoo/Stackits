/**
 * Import security policy (architecture rule 6).
 *
 * SVG is a document format with a scripting and network story attached. Stackits is offline-first
 * and opens untrusted files, so the policy is an allow-list evaluated on the parsed element tree —
 * not a regex on the source text, which is trivially bypassed by namespaces and entities.
 *
 * The policy is pure data + pure functions: the parser (Rust) consults the same table via
 * `crates/parser`, and the warning list it produces is what the UI shows before the document opens.
 */

/**
 * Elements that are always rejected, with the reason shown to the user.
 *
 * Keys are **lower-case local names**, because that is what {@link localName} produces
 * (`<foreignObject>` arrives here as `foreignobject`). A camelCase key would silently never match.
 */
export const FORBIDDEN_ELEMENTS: Readonly<Record<string, string>> = {
  script: "Scripts are never allowed in an opened document",
  foreignobject: "foreignObject allows arbitrary HTML and is not rendered",
  iframe: "External document embedding is disabled offline",
  audio: "Embedded media is not supported",
  video: "Embedded media is not supported",
  use: "Symbol references can pull in external content and are resolved at import instead",
  image: "Images are imported as embedded assets, not as external references",
};

/**
 * Attributes whose values are URL references (§6: no external references).
 *
 * Entries are **local names**: {@link checkElement} strips the namespace prefix before comparing,
 * so `xlink:href` and `href` are both matched by the single entry `href`. Listing `"xlink:href"`
 * here would be dead weight (it can never equal a local name) and would hide that guarantee.
 */
export const URL_ATTRIBUTES: readonly string[] = ["href", "src", "data", "poster", "action"];

/**
 * Event handler attributes (`on*`), rejected wholesale.
 *
 * Deliberately over-inclusive: any attribute whose local name begins with `on` and continues with
 * letters is treated as a handler. A false positive drops an exotic non-event attribute; a false
 * negative would let `onload` execute. Missing an event handler is a security bug, dropping an
 * exotic attribute is a cosmetic one, so this bias is intentional. Narrow it only together with
 * an allow-list of real SVG attributes to check against.
 */
export const EVENT_ATTRIBUTE_PATTERN = /^on[a-z]+$/i;

/** Resource schemes that never leave the machine. */
const ALLOWED_SCHEMES: readonly string[] = ["data:", "blob:"];

export type ViolationKind =
  "forbidden-element" | "event-attribute" | "external-reference" | "javascript-url";

export interface PolicyViolation {
  readonly kind: ViolationKind;
  /** Lower-cased, namespace-stripped element name. */
  readonly element: string;
  /** Attribute name when the violation is attribute-level; `null` for element-level. */
  readonly attribute: string | null;
  readonly reason: string;
}

/** Strip an XML namespace prefix (`svg:script` -> `script`) and lower-case the local name. */
export function localName(qualifiedName: string): string {
  const separator = qualifiedName.indexOf(":");
  const local = separator >= 0 ? qualifiedName.slice(separator + 1) : qualifiedName;
  return local.toLowerCase();
}

/**
 * Classify a single URL value.
 *
 * @returns `null` when the value is safe (relative, `data:`, `blob:`, inline fragment),
 *          otherwise the violation reason.
 */
export function classifyUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("#")) return null;

  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  if (schemeMatch === null) return null; // relative path — resolved inside the archive only

  const scheme = (schemeMatch[1] ?? "").toLowerCase();
  if (scheme === "javascript" || scheme === "vbscript") {
    return `Executable ${scheme}: URLs are blocked`;
  }
  if (ALLOWED_SCHEMES.includes(`${scheme}:`)) return null;
  return `External ${scheme}: references are blocked while offline`;
}

/**
 * Check one element/attribute pair against the policy.
 *
 * @param elementName Qualified element name as it appeared in the source.
 * @param attributes Attribute map in source order.
 * @returns All violations found on this element (never throws).
 */
export function checkElement(
  elementName: string,
  attributes: Readonly<Record<string, string>>,
): PolicyViolation[] {
  const violations: PolicyViolation[] = [];
  const name = localName(elementName);

  const forbiddenReason = FORBIDDEN_ELEMENTS[name];
  if (forbiddenReason !== undefined) {
    violations.push({
      kind: "forbidden-element",
      element: name,
      attribute: null,
      reason: forbiddenReason,
    });
  }

  for (const [attributeName, attributeValue] of Object.entries(attributes)) {
    const local = localName(attributeName);
    if (EVENT_ATTRIBUTE_PATTERN.test(local)) {
      violations.push({
        kind: "event-attribute",
        element: name,
        attribute: local,
        reason: "Inline event handlers are stripped at import",
      });
      continue;
    }
    if (!URL_ATTRIBUTES.includes(local)) continue;
    const reason = classifyUrl(attributeValue);
    if (reason === null) continue;
    violations.push({
      kind: local === "href" ? "external-reference" : "javascript-url",
      element: name,
      attribute: local,
      reason,
    });
  }

  return violations;
}
