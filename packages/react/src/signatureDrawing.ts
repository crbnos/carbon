// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

type Point = { x: number; y: number };

/** The canvas calls a drawing needs: a `CanvasRenderingContext2D` or a fake. */
export type SignatureContext = Pick<
  CanvasRenderingContext2D,
  | "beginPath"
  | "moveTo"
  | "lineTo"
  | "quadraticCurveTo"
  | "stroke"
  | "clearRect"
  | "save"
  | "restore"
  | "setTransform"
> & {
  strokeStyle: CanvasRenderingContext2D["strokeStyle"];
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
};

/** The pen width in CSS pixels. */
const LINE_WIDTH = 2;

const midpoint = (a: Point, b: Point): Point => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2
});

/**
 * The strokes of a signature and how they are drawn, apart from the DOM so
 * it can be tested. Points are CSS pixels. Each move draws a quadratic curve
 * from the midpoint of the last two points, through the last point, to the
 * midpoint of the last point and the new one, so a stroke is smooth. A tap
 * draws a dot. `onChange` reports whether the pad is empty, once per change
 * of that answer and on every clear.
 */
export function createSignatureDrawing(options: {
  getContext: () => SignatureContext | null;
  getSize: () => { width: number; height: number };
  getColor: () => string;
  onChange?: (isEmpty: boolean) => void;
}) {
  const strokes: Point[][] = [];
  let current: Point[] | null = null;

  const begin = (context: SignatureContext) => {
    context.strokeStyle = options.getColor();
    context.lineWidth = LINE_WIDTH;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.beginPath();
  };

  const drawStroke = (context: SignatureContext, points: Point[]) => {
    if (points.length === 0) return;
    begin(context);
    const [first] = points;
    context.moveTo(first!.x, first!.y);
    if (points.length === 1) {
      context.lineTo(first!.x + 0.01, first!.y + 0.01);
    } else {
      for (let i = 1; i < points.length; i++) {
        const control = points[i - 1]!;
        const end = midpoint(control, points[i]!);
        context.quadraticCurveTo(control.x, control.y, end.x, end.y);
      }
      const last = points[points.length - 1]!;
      context.lineTo(last.x, last.y);
    }
    context.stroke();
  };

  return {
    /** Starts a stroke at a point. */
    start(point: Point) {
      const wasEmpty = strokes.length === 0;
      current = [point];
      strokes.push(current);
      const context = options.getContext();
      if (context) drawStroke(context, current);
      if (wasEmpty) options.onChange?.(false);
    },
    /** Extends the stroke in progress to a point. */
    move(point: Point) {
      if (!current) return;
      const previous = current[current.length - 1]!;
      const beforePrevious = current[current.length - 2] ?? previous;
      current.push(point);
      const context = options.getContext();
      if (!context) return;
      begin(context);
      const from = midpoint(beforePrevious, previous);
      const to = midpoint(previous, point);
      context.moveTo(from.x, from.y);
      context.quadraticCurveTo(previous.x, previous.y, to.x, to.y);
      context.stroke();
    },
    /** Ends the stroke in progress. */
    end() {
      current = null;
    },
    /** Removes every stroke and blanks the canvas. */
    clear() {
      strokes.length = 0;
      current = null;
      const context = options.getContext();
      if (context) {
        const { width, height } = options.getSize();
        context.clearRect(0, 0, width, height);
      }
      options.onChange?.(true);
    },
    /** Draws every stroke again, after the canvas was resized. */
    redraw() {
      const context = options.getContext();
      if (!context) return;
      const { width, height } = options.getSize();
      context.clearRect(0, 0, width, height);
      for (const stroke of strokes) drawStroke(context, stroke);
    },
    isEmpty() {
      return strokes.length === 0;
    }
  };
}
