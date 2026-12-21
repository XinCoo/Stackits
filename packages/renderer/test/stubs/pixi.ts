/**
 * Minimal PixiJS stub for Vitest. The real v8 package pulls DOM/WebGL at import time; unit tests
 * never draw, they inject structural fakes. Keeping this stub local makes importing
 * `@stackits/renderer` side-effect free in Node (S1-1.1, decision D6).
 */

class Point {
  public x = 0;
  public y = 0;
  public set(x: number, y: number): void {
    this.x = x;
    this.y = y;
  }
}

class DisplayObject {
  public readonly position = new Point();
  public readonly scale = new Point();
  public readonly skew = new Point();
  public rotation = 0;
  public alpha = 1;
  public visible = true;
  public label = "";
  public setAttrs(config: Record<string, unknown>): void {
    if (typeof config.x === "number") this.position.x = config.x;
    if (typeof config.y === "number") this.position.y = config.y;
    if (typeof config.rotation === "number") this.rotation = config.rotation;
    if (typeof config.scaleX === "number") this.scale.x = config.scaleX;
    if (typeof config.scaleY === "number") this.scale.y = config.scaleY;
    if (typeof config.skewX === "number") this.skew.x = config.skewX;
    if (typeof config.alpha === "number") this.alpha = config.alpha;
    if (typeof config.visible === "boolean") this.visible = config.visible;
    if (typeof config.label === "string") this.label = config.label;
  }
  public destroy(): void {}
}

class Graphics extends DisplayObject {
  public rect(): this {
    return this;
  }
  public circle(): this {
    return this;
  }
  public ellipse(): this {
    return this;
  }
  public moveTo(): this {
    return this;
  }
  public lineTo(): this {
    return this;
  }
  public fill(): this {
    return this;
  }
  public stroke(): this {
    return this;
  }
  public clear(): this {
    return this;
  }
}

class Text extends DisplayObject {
  public constructor(public readonly config: Record<string, unknown> = {}) {
    super();
  }
}

class Container extends DisplayObject {
  public readonly children: DisplayObject[] = [];
  public addChild(child: DisplayObject): void {
    this.children.push(child);
  }
  public addChildAt(child: DisplayObject, index: number): void {
    this.children.splice(index, 0, child);
  }
  public removeChildAt(index: number): DisplayObject | undefined {
    return this.children.splice(index, 1)[0];
  }
  public removeChildren(): void {
    this.children.length = 0;
  }
}

class Application {
  public readonly stage = new Container();
  public readonly renderer = { type: 1 };
  public readonly canvas = {
    setAttribute: (key: string, value: string): void => {
      void key;
      void value;
    },
  };
  public renderCount = 0;
  public async init(): Promise<void> {}
  public render(): void {
    this.renderCount += 1;
  }
  public destroy(): void {}
}

export const RendererType = Object.freeze({ WEBGL: 1, WEBGPU: 2 });
export { Application, Container, Graphics, Text };
export default { Application, Container, Graphics, Text, RendererType };
