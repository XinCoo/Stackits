/**
 * Test double for the `konva` package (S0-5.2).
 *
 * The real Konva main entry resolves to `lib/index-node.js`, which `require("canvas")` — an
 * optional native module that is deliberately not a project dependency. Node-side Vitest imports
 * `@stackits/renderer` through the package index, so loading the real entry would break every
 * existing renderer test with `Cannot find module 'canvas'`. Both Vitest configs alias `konva`
 * to this file; production builds still import the real library.
 *
 * Only the surface consumed by `src/konva-backend.ts` is provided. Tests that need to assert
 * drawing use `KonvaBackend.withDependencies(...)` with their own fakes; this stub exists solely
 * to keep module import side-effect free.
 */

interface StubAttrs {
  [key: string]: unknown;
}

class StubNode {
  public readonly attrs: StubAttrs = {};

  public setAttrs(config: StubAttrs): void {
    Object.assign(this.attrs, config);
  }

  public setAttr(key: string, value: unknown): void {
    this.attrs[key] = value;
  }

  public opacity(value?: number): number | this {
    if (value === undefined) return (this.attrs.opacity as number | undefined) ?? 1;
    this.attrs.opacity = value;
    return this;
  }

  public visible(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.visible as boolean | undefined) ?? true;
    this.attrs.visible = value;
    return this;
  }

  public listening(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.listening as boolean | undefined) ?? true;
    this.attrs.listening = value;
    return this;
  }

  public name(value?: string): string | this {
    if (value === undefined) return (this.attrs.name as string | undefined) ?? "";
    this.attrs.name = value;
    return this;
  }

  public getClientRect(): { x: number; y: number; width: number; height: number } {
    return {
      x: (this.attrs.x as number | undefined) ?? 0,
      y: (this.attrs.y as number | undefined) ?? 0,
      width: (this.attrs.width as number | undefined) ?? 0,
      height: (this.attrs.height as number | undefined) ?? 0,
    };
  }

  public destroy(): void {
    this.attrs.destroyed = true;
  }
}

class StubLayer extends StubNode {
  public readonly children: StubNode[] = [];

  public add(shape: StubNode): void {
    this.children.push(shape);
  }

  public destroyChildren(): void {
    this.children.length = 0;
  }

  public position(value: { readonly x: number; readonly y: number }): void {
    this.setAttrs({ position: value });
  }

  public scale(value: { readonly x: number; readonly y: number }): void {
    this.setAttrs({ scale: value });
  }

  public batchDraw(): void {
    /* no canvas in the stub; the stable surface is what matters here */
  }
}

class StubStage extends StubNode {
  public readonly layers: StubLayer[] = [];
  public readonly config: StubAttrs;
  private readonly host: {
    appendChild?(node: unknown): void;
    removeChild?(node: unknown): void;
  } | null;
  private readonly marker: {
    setAttribute(name: string, value: string): void;
    remove(): void;
  } | null;

  public constructor(config: StubAttrs) {
    super();
    this.config = config;
    this.host = (config.container ?? null) as typeof this.host;
    const documentRef = globalThis as unknown as {
      document?: {
        createElement(tag: string): { setAttribute(k: string, v: string): void; remove(): void };
      };
    };
    this.marker = documentRef.document?.createElement("div") ?? null;
    this.marker?.setAttribute("data-konva-stage", "true");
    if (this.marker !== null) this.host?.appendChild?.(this.marker);
  }

  public add(layer: StubLayer): void {
    this.layers.push(layer);
  }

  public getIntersection(): null {
    return null;
  }

  public position(value: { readonly x: number; readonly y: number }): void {
    this.setAttrs({ position: value });
  }

  public scale(value: { readonly x: number; readonly y: number }): void {
    this.setAttrs({ scale: value });
  }

  public toDataURL(): string {
    return "data:image/png;base64,AA==";
  }

  public override destroy(): void {
    super.destroy();
    this.marker?.remove();
  }
}

const KonvaStub = {
  Stage: StubStage,
  Layer: StubLayer,
  Rect: StubNode,
  Path: StubNode,
  Ellipse: StubNode,
  Line: StubNode,
  Text: StubNode,
};

export default KonvaStub;
